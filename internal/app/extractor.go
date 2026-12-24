package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxExtractionImageBytes = 8 << 20
	maxExtractionHintBytes  = 16 << 10
	maxExtractionPixels     = 40_000_000
)

type extractionProfile string

const (
	profileBase              extractionProfile = "BASE"
	profileLogistics         extractionProfile = "LOGISTICS"
	profilePharmaPerishables extractionProfile = "PHARMA_PERISHABLES"
)

type sourceOrigin string

const (
	sourceImageVision sourceOrigin = "IMAGE_VISION"
	sourceDecoderHint sourceOrigin = "DECODER_HINT"
	sourceHybrid      sourceOrigin = "HYBRID"
)

type gs1Data struct {
	GTIN      *string `json:"gtin"`
	Lot       *string `json:"lot"`
	ExpiryRaw *string `json:"expiry_raw"`
	ExpiryISO *string `json:"expiry_iso"`
	Serial    *string `json:"serial"`
	SSCC      *string `json:"sscc"`
}

type extractedCode struct {
	Symbology          *string      `json:"symbology"`
	RawValue           *string      `json:"raw_value"`
	Status             string       `json:"status"`
	Confidence         float64      `json:"confidence"`
	SourceOrigin       sourceOrigin `json:"source_origin"`
	SymbologyConfirmed bool         `json:"symbology_confirmed"`
	GS1                gs1Data      `json:"gs1"`
	PrintedText        *string      `json:"printed_sku_or_text"`
	Notes              *string      `json:"notes"`
}

type extractionResult struct {
	ProfileUsed extractionProfile `json:"profile_used"`
	Codes       []extractedCode   `json:"codes"`
}

type modelExtractionResult struct {
	ProfileUsed string               `json:"profile_used"`
	Codes       []modelExtractedCode `json:"codes"`
}

type modelExtractedCode struct {
	Symbology             *string  `json:"symbology"`
	RawValue              *string  `json:"raw_value"`
	Status                string   `json:"status"`
	Confidence            *float64 `json:"confidence"`
	ImageConfirmsRawValue *bool    `json:"image_confirms_raw_value"`
	SymbologyConfirmed    *bool    `json:"symbology_confirmed"`
	GS1                   *gs1Data `json:"gs1"`
	PrintedText           *string  `json:"printed_sku_or_text"`
	Notes                 *string  `json:"notes"`
}

type visionClient interface {
	Extract(context.Context, string, []byte) (string, error)
	Model() string
}

type ollamaVisionClient struct {
	baseURL string
	model   string
	client  *http.Client
}

func newOllamaVisionClient(baseURL, model string) *ollamaVisionClient {
	return &ollamaVisionClient{
		baseURL: strings.TrimRight(baseURL, "/"),
		model:   model,
		client:  &http.Client{Timeout: 120 * time.Second},
	}
}

func (c *ollamaVisionClient) Model() string { return c.model }

func (c *ollamaVisionClient) Extract(ctx context.Context, prompt string, imageBytes []byte) (string, error) {
	parsedURL, err := url.ParseRequestURI(c.baseURL)
	if err != nil || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") || parsedURL.Host == "" {
		return "", errors.New("OLLAMA_BASE_URL debe ser una URL HTTP(S) válida")
	}
	if c.model == "" {
		return "", errors.New("OLLAMA_VISION_MODEL no está configurado")
	}

	payload := struct {
		Model    string `json:"model"`
		Messages []struct {
			Role    string   `json:"role"`
			Content string   `json:"content"`
			Images  []string `json:"images,omitempty"`
		} `json:"messages"`
		Stream  bool           `json:"stream"`
		Format  string         `json:"format"`
		Options map[string]any `json:"options"`
	}{Model: c.model, Stream: false, Format: "json", Options: map[string]any{
		"temperature": 0,
		"num_ctx":     8192,
		"num_predict": 2048,
	}}
	payload.Messages = append(payload.Messages, struct {
		Role    string   `json:"role"`
		Content string   `json:"content"`
		Images  []string `json:"images,omitempty"`
	}{Role: "user", Content: prompt, Images: []string{base64.StdEncoding.EncodeToString(imageBytes)}})

	body, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("serializar solicitud Ollama: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/api/chat", bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("crear solicitud Ollama: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("llamar Ollama: %w", err)
	}
	defer resp.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return "", fmt.Errorf("leer respuesta Ollama: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("Ollama respondió HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(responseBody)))
	}

	var output struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := json.Unmarshal(responseBody, &output); err != nil {
		return "", fmt.Errorf("respuesta Ollama inválida: %w", err)
	}
	if strings.TrimSpace(output.Message.Content) == "" {
		return "", errors.New("Ollama devolvió una respuesta vacía")
	}
	return output.Message.Content, nil
}

func allowedSymbologies(profile extractionProfile) []string {
	switch profile {
	case profileBase:
		return []string{"EAN_13", "EAN_8", "UPC_A", "UPC_E", "CODE_128", "GS1_128", "ITF_14", "QR_CODE", "DATA_MATRIX"}
	case profileLogistics:
		return []string{"CODE_128", "GS1_128", "ITF_14", "PDF_417", "MAXICODE", "QR_CODE", "DATA_MATRIX"}
	case profilePharmaPerishables:
		return []string{"EAN_13", "GS1_128", "GS1_DATABAR", "DATA_MATRIX", "QR_CODE"}
	default:
		return nil
	}
}

const extractionPromptTemplate = `Eres un extractor visual de códigos de inventario y trazabilidad. Analiza la imagen adjunta y devuelve únicamente un objeto JSON válido, sin markdown ni texto adicional.

Perfil activo: {PROFILE}
Simbologías permitidas para este perfil: {ALLOWED_SYMBOLOGIES}
Dato previo opcional del decodificador (solo pista no autoritativa; ignora sus campos confidence y symbology): {DECODER_HINT_JSON_OR_NULL}

Reglas:
1. No inventes ni completes dígitos. Si no hay imagen útil o el código es ilegible/cortado, raw_value debe ser null y status UNREADABLE.
2. La imagen es la fuente visual. image_confirms_raw_value solo es true cuando puedes leer el raw_value completo directamente de la imagen, sin apoyarte en la pista. La pista solo puede corroborar ese mismo valor; nunca reemplaza ni contradice la imagen.
3. symbology es el tipo visual del símbolo; no lo confundas con los identificadores GS1.
4. Lee AI GS1 cuando sean visibles: GTIN (01), lote (10), caducidad (17), serie (21), SSCC (00).
5. expiry_raw conserva YYMMDD. expiry_iso solo si los seis dígitos son legibles y representan fecha válida.
6. confidence va de 0 a 1. symbology_confirmed solo es true cuando la forma visual confirma la simbología. Si no se confirma, confidence no debe exceder 0.50.
7. No generes source_origin: el servidor lo asignará después de conciliar la imagen con la pista.

Esquema exacto; todos los campos deben estar presentes y usar valores string/null según corresponda. Usa codes: [] si no detectas códigos:
{"profile_used":"{PROFILE}","codes":[{"symbology":null,"raw_value":null,"status":"UNREADABLE","confidence":0.0,"image_confirms_raw_value":false,"symbology_confirmed":false,"gs1":{"gtin":null,"lot":null,"expiry_raw":null,"expiry_iso":null,"serial":null,"sscc":null},"printed_sku_or_text":null,"notes":null}]}`

func buildExtractionPrompt(profile extractionProfile, hintRawValue *string) (string, error) {
	if len(allowedSymbologies(profile)) == 0 {
		return "", errors.New("Perfil no válido")
	}
	hintJSON := []byte("null")
	if hintRawValue != nil {
		encodedHint, err := json.Marshal(struct {
			RawValue string `json:"raw_value"`
		}{RawValue: *hintRawValue})
		if err != nil {
			return "", fmt.Errorf("serializar pista del decodificador: %w", err)
		}
		hintJSON = encodedHint
	}
	allowedJSON, err := json.Marshal(allowedSymbologies(profile))
	if err != nil {
		return "", fmt.Errorf("serializar simbologías permitidas: %w", err)
	}
	prompt := strings.NewReplacer(
		"{PROFILE}", string(profile),
		"{ALLOWED_SYMBOLOGIES}", string(allowedJSON),
		"{DECODER_HINT_JSON_OR_NULL}", string(hintJSON),
	).Replace(extractionPromptTemplate)
	if strings.Contains(prompt, "{PROFILE}") || strings.Contains(prompt, "{DECODER_HINT_JSON_OR_NULL}") {
		return "", errors.New("El prompt contiene placeholders sin resolver")
	}
	return prompt, nil
}

func parseDecoderHint(raw string) (*string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	if len(raw) > maxExtractionHintBytes || !json.Valid([]byte(raw)) {
		return nil, errors.New("decoder_hint_json debe ser JSON válido de hasta 16 KiB")
	}
	var hint any
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&hint); err != nil {
		return nil, errors.New("decoder_hint_json debe ser JSON válido")
	}
	values, isObject := hint.(map[string]any)
	if hint != nil && !isObject {
		return nil, errors.New("decoder_hint_json debe ser un objeto JSON o null")
	}
	value, exists := values["raw_value"]
	if !exists || value == nil {
		return nil, nil
	}
	rawValue, ok := value.(string)
	if !ok || len(rawValue) > 512 {
		return nil, errors.New("decoder_hint_json.raw_value debe ser texto de hasta 512 bytes")
	}
	rawValue = strings.TrimSpace(rawValue)
	if rawValue == "" {
		return nil, nil
	}
	for _, placeholder := range []string{"{PROFILE}", "{DECODER_HINT_JSON_OR_NULL}", "{ALLOWED_SYMBOLOGIES}"} {
		if strings.Contains(rawValue, placeholder) {
			return nil, errors.New("decoder_hint_json.raw_value contiene un placeholder reservado")
		}
	}
	return &rawValue, nil
}

func validateExtractionImage(data []byte, declaredMIME string) (string, error) {
	if len(data) == 0 {
		return "", errors.New("La imagen está vacía")
	}
	if len(data) > maxExtractionImageBytes {
		return "", errors.New("La imagen excede el máximo de 8 MiB")
	}
	mediaType, _, err := mime.ParseMediaType(declaredMIME)
	if err != nil {
		return "", errors.New("El MIME de la imagen no es válido")
	}
	if mediaType != "image/png" && mediaType != "image/jpeg" {
		return "", errors.New("Formato de imagen no soportado; usa PNG o JPEG")
	}
	detected := http.DetectContentType(data[:min(len(data), 512)])
	detectedType, _, _ := mime.ParseMediaType(detected)
	if detectedType != mediaType {
		return "", errors.New("El MIME declarado no coincide con el contenido de la imagen")
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 {
		return "", errors.New("El archivo no contiene una imagen PNG/JPEG válida")
	}
	if int64(config.Width)*int64(config.Height) > maxExtractionPixels {
		return "", errors.New("La imagen excede el límite de resolución permitido")
	}
	return mediaType, nil
}

func decodeModelExtraction(raw string, profile extractionProfile, decoderHint *string) (extractionResult, error) {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```") {
		lines := strings.Split(text, "\n")
		if len(lines) < 3 || !strings.HasPrefix(strings.TrimSpace(lines[len(lines)-1]), "```") {
			return extractionResult{}, errors.New("La respuesta del modelo contiene markdown inválido")
		}
		text = strings.TrimSpace(strings.Join(lines[1:len(lines)-1], "\n"))
	}
	if err := requireJSONFields(text, "profile_used", "codes"); err != nil {
		return extractionResult{}, err
	}
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.DisallowUnknownFields()
	var modelResult modelExtractionResult
	if err := decoder.Decode(&modelResult); err != nil {
		return extractionResult{}, fmt.Errorf("JSON de extracción inválido: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return extractionResult{}, errors.New("La respuesta del modelo contiene datos adicionales")
	}
	if extractionProfile(modelResult.ProfileUsed) != profile {
		return extractionResult{}, errors.New("El modelo devolvió un perfil distinto al solicitado")
	}
	if modelResult.Codes == nil {
		return extractionResult{}, errors.New("codes debe ser un arreglo JSON")
	}
	if len(modelResult.Codes) > 64 {
		return extractionResult{}, errors.New("La respuesta excede el máximo de 64 códigos")
	}

	result := extractionResult{ProfileUsed: profile, Codes: make([]extractedCode, 0, len(modelResult.Codes))}
	allowed := make(map[string]bool, len(allowedSymbologies(profile)))
	for _, symbology := range allowedSymbologies(profile) {
		allowed[symbology] = true
	}
	var shape struct {
		Codes []json.RawMessage `json:"codes"`
	}
	if err := json.Unmarshal([]byte(text), &shape); err != nil {
		return extractionResult{}, errors.New("La respuesta del modelo no tiene la forma esperada")
	}
	for _, rawCode := range shape.Codes {
		if err := requireJSONFields(string(rawCode), "symbology", "raw_value", "status", "confidence", "image_confirms_raw_value", "symbology_confirmed", "gs1", "printed_sku_or_text", "notes"); err != nil {
			return extractionResult{}, err
		}
		var rawFields struct {
			Confidence            *float64        `json:"confidence"`
			ImageConfirmsRawValue *bool           `json:"image_confirms_raw_value"`
			SymbologyConfirmed    *bool           `json:"symbology_confirmed"`
			GS1                   json.RawMessage `json:"gs1"`
		}
		if err := json.Unmarshal(rawCode, &rawFields); err != nil || rawFields.Confidence == nil || rawFields.ImageConfirmsRawValue == nil || rawFields.SymbologyConfirmed == nil {
			return extractionResult{}, errors.New("confidence, image_confirms_raw_value y symbology_confirmed son obligatorios y no nulos")
		}
		if err := requireJSONFields(string(rawFields.GS1), "gtin", "lot", "expiry_raw", "expiry_iso", "serial", "sscc"); err != nil {
			return extractionResult{}, err
		}
	}
	for _, modelCode := range modelResult.Codes {
		code, err := validateModelCode(modelCode, allowed)
		if err != nil {
			return extractionResult{}, err
		}
		code.SourceOrigin = sourceImageVision
		if decoderHint != nil && code.RawValue != nil && modelCode.ImageConfirmsRawValue != nil && *modelCode.ImageConfirmsRawValue {
			if *decoderHint == *code.RawValue {
				code.SourceOrigin = sourceHybrid
			} else {
				code.Notes = appendNote(code.Notes, "La pista del decodificador no coincide; se conserva la lectura visual.")
			}
		} else if decoderHint != nil && code.Status == "UNREADABLE" {
			code.Notes = appendNote(code.Notes, "La pista del decodificador no fue confirmada visualmente.")
		}
		result.Codes = append(result.Codes, code)
	}
	return result, nil
}

func requireJSONFields(raw string, fields ...string) error {
	var object map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw), &object); err != nil || object == nil {
		return errors.New("La respuesta JSON del modelo debe ser un objeto")
	}
	for _, field := range fields {
		if _, ok := object[field]; !ok {
			return fmt.Errorf("Falta el campo obligatorio %q en la respuesta del modelo", field)
		}
	}
	return nil
}

func validateModelCode(code modelExtractedCode, allowed map[string]bool) (extractedCode, error) {
	if code.Status != "READ" && code.Status != "PARTIAL" && code.Status != "UNREADABLE" {
		return extractedCode{}, fmt.Errorf("Estado de código inválido: %q", code.Status)
	}
	if code.Confidence == nil || code.ImageConfirmsRawValue == nil || code.SymbologyConfirmed == nil || code.GS1 == nil {
		return extractedCode{}, errors.New("confidence, image_confirms_raw_value, symbology_confirmed y gs1 son obligatorios")
	}
	confidence := *code.Confidence
	imageConfirmsRawValue := *code.ImageConfirmsRawValue
	symbologyConfirmed := *code.SymbologyConfirmed
	if math.IsNaN(confidence) || math.IsInf(confidence, 0) || confidence < 0 || confidence > 1 {
		return extractedCode{}, errors.New("Confidence fuera del rango 0..1")
	}
	if code.Symbology != nil && !allowed[*code.Symbology] {
		return extractedCode{}, fmt.Errorf("Simbología no permitida para el perfil: %q", *code.Symbology)
	}
	if symbologyConfirmed && code.Symbology == nil {
		return extractedCode{}, errors.New("No se puede confirmar una simbología ausente")
	}
	if code.Status == "UNREADABLE" {
		if code.RawValue != nil {
			return extractedCode{}, errors.New("UNREADABLE requiere raw_value null")
		}
		if imageConfirmsRawValue {
			return extractedCode{}, errors.New("UNREADABLE no puede confirmar el raw_value completo")
		}
	} else if code.RawValue == nil || strings.TrimSpace(*code.RawValue) == "" {
		return extractedCode{}, errors.New("READ/PARTIAL requiere raw_value")
	}
	if code.Status == "READ" && !imageConfirmsRawValue {
		return extractedCode{}, errors.New("READ requiere confirmación visual independiente de la pista")
	}
	if code.RawValue != nil && (len(*code.RawValue) > 512 || !utf8.ValidString(*code.RawValue)) {
		return extractedCode{}, errors.New("raw_value debe tener como máximo 512 bytes")
	}
	if !validOptionalText(code.PrintedText, 2048) || !validOptionalText(code.Notes, 2048) {
		return extractedCode{}, errors.New("printed_sku_or_text y notes no deben exceder 2048 bytes")
	}
	if code.Symbology != nil && code.RawValue != nil && code.Status == "READ" {
		if err := validateBarcodeValue(*code.Symbology, *code.RawValue); err != nil {
			return extractedCode{}, err
		}
	}
	gs1, err := validateGS1(*code.GS1)
	if err != nil {
		return extractedCode{}, err
	}
	if !symbologyConfirmed && confidence > 0.5 {
		confidence = 0.5
	}
	return extractedCode{
		Symbology:          code.Symbology,
		RawValue:           code.RawValue,
		Status:             code.Status,
		Confidence:         confidence,
		SymbologyConfirmed: symbologyConfirmed,
		GS1:                gs1,
		PrintedText:        code.PrintedText,
		Notes:              code.Notes,
	}, nil
}

func validateGS1(fields gs1Data) (gs1Data, error) {
	if fields.GTIN != nil && !validGTIN(*fields.GTIN, 14) {
		return gs1Data{}, errors.New("GS1 GTIN debe contener 14 dígitos y un dígito de control válido")
	}
	if fields.SSCC != nil && !validGTIN(*fields.SSCC, 18) {
		return gs1Data{}, errors.New("GS1 SSCC debe contener 18 dígitos y un dígito de control válido")
	}
	if !validOptionalText(fields.Lot, 256) || !validOptionalText(fields.Serial, 256) {
		return gs1Data{}, errors.New("GS1 lot y serial no deben exceder 256 bytes")
	}
	if fields.ExpiryRaw == nil {
		if fields.ExpiryISO != nil {
			return gs1Data{}, errors.New("expiry_iso requiere expiry_raw")
		}
		return fields, nil
	}
	iso, err := gs1ExpiryISO(*fields.ExpiryRaw)
	if err != nil {
		return gs1Data{}, err
	}
	if fields.ExpiryISO != nil && *fields.ExpiryISO != iso {
		return gs1Data{}, errors.New("expiry_iso no coincide con expiry_raw")
	}
	fields.ExpiryISO = &iso
	return fields, nil
}

func validOptionalText(value *string, maxBytes int) bool {
	return value == nil || (utf8.ValidString(*value) && len(*value) <= maxBytes)
}

func validGTIN(value string, length int) bool {
	if len(value) != length {
		return false
	}
	for _, digit := range value {
		if digit < '0' || digit > '9' {
			return false
		}
	}
	sum := 0
	weight := 3
	for i := len(value) - 2; i >= 0; i-- {
		sum += int(value[i]-'0') * weight
		if weight == 3 {
			weight = 1
		} else {
			weight = 3
		}
	}
	return (10-sum%10)%10 == int(value[len(value)-1]-'0')
}

func gs1ExpiryISO(raw string) (string, error) {
	if len(raw) != 6 {
		return "", errors.New("GS1 expiry_raw debe tener formato YYMMDD")
	}
	for _, digit := range raw {
		if digit < '0' || digit > '9' {
			return "", errors.New("GS1 expiry_raw debe tener formato YYMMDD")
		}
	}
	yy, _ := strconv.Atoi(raw[:2])
	month, _ := strconv.Atoi(raw[2:4])
	day, _ := strconv.Atoi(raw[4:])
	if month < 1 || month > 12 || day > 31 {
		return "", errors.New("GS1 expiry_raw no representa una fecha válida")
	}
	year := 2000 + yy
	if yy >= 50 {
		year = 1900 + yy
	}
	if day == 0 {
		day = time.Date(year, time.Month(month)+1, 0, 0, 0, 0, 0, time.UTC).Day()
	}
	date := time.Date(year, time.Month(month), day, 0, 0, 0, 0, time.UTC)
	if date.Year() != year || int(date.Month()) != month || date.Day() != day {
		return "", errors.New("GS1 expiry_raw no representa una fecha válida")
	}
	return date.Format("2006-01-02"), nil
}

func validateBarcodeValue(symbology, value string) error {
	var length int
	switch symbology {
	case "EAN_13":
		length = 13
	case "EAN_8":
		length = 8
	case "UPC_A":
		length = 12
	case "ITF_14":
		length = 14
	case "UPC_E":
		if len(value) != 8 || !digitsOnly(value) || !validUPCE(value) {
			return errors.New("UPC_E debe tener 8 dígitos y un dígito de control válido")
		}
		return nil
	default:
		return nil
	}
	if !validGTIN(value, length) {
		return fmt.Errorf("%s debe tener %d dígitos y un dígito de control válido", symbology, length)
	}
	return nil
}

func digitsOnly(value string) bool {
	for _, digit := range value {
		if digit < '0' || digit > '9' {
			return false
		}
	}
	return true
}

func validUPCE(value string) bool {
	if len(value) != 8 || !digitsOnly(value) || (value[0] != '0' && value[0] != '1') {
		return false
	}
	compressed := value[1:7]
	var manufacturer, product string
	switch compressed[5] {
	case '0', '1', '2':
		manufacturer = compressed[:2] + string(compressed[5]) + "00"
		product = "00" + compressed[2:5]
	case '3':
		manufacturer = compressed[:3] + "00"
		product = "000" + compressed[3:5]
	case '4':
		manufacturer = compressed[:4] + "0"
		product = "0000" + string(compressed[4])
	default:
		manufacturer = compressed[:5]
		product = "0000" + string(compressed[5])
	}
	upca := string(value[0]) + manufacturer + product + string(value[7])
	return validGTIN(upca, 12)
}

func appendNote(existing *string, note string) *string {
	if existing == nil || strings.TrimSpace(*existing) == "" {
		return &note
	}
	combined := strings.TrimSpace(*existing) + " " + note
	return &combined
}

func (a *App) extractCodes(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxExtractionImageBytes+(64<<10))
	if e := r.ParseMultipartForm(maxExtractionImageBytes); e != nil {
		var maxErr *http.MaxBytesError
		if errors.As(e, &maxErr) {
			err(w, http.StatusRequestEntityTooLarge, "La solicitud excede el límite permitido")
			return
		}
		err(w, http.StatusBadRequest, "Se requiere una solicitud multipart/form-data válida")
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}
	if e := rejectUnknownExtractionFields(r.MultipartForm); e != nil {
		err(w, http.StatusBadRequest, e.Error())
		return
	}

	profileValues := r.MultipartForm.Value["profile"]
	if len(profileValues) != 1 {
		err(w, http.StatusBadRequest, "profile es obligatorio y debe enviarse una sola vez")
		return
	}
	profile := extractionProfile(strings.TrimSpace(profileValues[0]))
	if len(allowedSymbologies(profile)) == 0 {
		err(w, http.StatusUnprocessableEntity, "Perfil inválido; usa BASE, LOGISTICS o PHARMA_PERISHABLES")
		return
	}
	files := r.MultipartForm.File["image"]
	if len(files) != 1 {
		err(w, http.StatusBadRequest, "Se requiere exactamente una imagen en el campo image")
		return
	}
	if files[0].Size > maxExtractionImageBytes {
		err(w, http.StatusRequestEntityTooLarge, "La imagen excede el máximo de 8 MiB")
		return
	}
	file, openErr := files[0].Open()
	if openErr != nil {
		err(w, http.StatusBadRequest, "No se pudo leer la imagen")
		return
	}
	imageBytes, readErr := io.ReadAll(io.LimitReader(file, maxExtractionImageBytes+1))
	closeErr := file.Close()
	if readErr != nil || closeErr != nil {
		err(w, http.StatusBadRequest, "No se pudo leer la imagen")
		return
	}
	if len(imageBytes) > maxExtractionImageBytes {
		err(w, http.StatusRequestEntityTooLarge, "La imagen excede el máximo de 8 MiB")
		return
	}
	if _, e := validateExtractionImage(imageBytes, files[0].Header.Get("Content-Type")); e != nil {
		err(w, http.StatusUnsupportedMediaType, e.Error())
		return
	}
	hintValues := r.MultipartForm.Value["decoder_hint_json"]
	if len(hintValues) > 1 {
		err(w, http.StatusBadRequest, "decoder_hint_json solo puede enviarse una vez")
		return
	}
	hintValue := ""
	if len(hintValues) == 1 {
		hintValue = hintValues[0]
	}
	hintRawValue, e := parseDecoderHint(hintValue)
	if e != nil {
		err(w, http.StatusBadRequest, e.Error())
		return
	}
	if !a.AIOn {
		err(w, http.StatusServiceUnavailable, "La extracción con IA está deshabilitada")
		return
	}
	if a.vision == nil {
		err(w, http.StatusServiceUnavailable, "No hay un modelo visual configurado")
		return
	}
	if a.Pool == nil {
		err(w, http.StatusServiceUnavailable, "La persistencia de auditoría no está configurada")
		return
	}
	prompt, e := buildExtractionPrompt(profile, hintRawValue)
	if e != nil {
		err(w, http.StatusInternalServerError, "No se pudo construir el prompt de extracción")
		return
	}
	modelJSON, e := a.vision.Extract(r.Context(), prompt, imageBytes)
	if e != nil {
		err(w, http.StatusBadGateway, "No se pudo completar la extracción visual")
		return
	}
	result, e := decodeModelExtraction(modelJSON, profile, hintRawValue)
	if e != nil {
		err(w, http.StatusBadGateway, "La respuesta del modelo no pasó la validación")
		return
	}
	extractionID, e := a.persistExtraction(r.Context(), user(r), profile, a.vision.Model(), result)
	if e != nil {
		err(w, http.StatusInternalServerError, "No se pudo persistir la auditoría de extracción")
		return
	}
	a.audit(r, user(r), "extraccion_codigo", extractionID)
	write(w, http.StatusOK, map[string]any{
		"id":           extractionID,
		"model":        a.vision.Model(),
		"profile_used": result.ProfileUsed,
		"codes":        result.Codes,
	})
}

func rejectUnknownExtractionFields(form *multipart.Form) error {
	if form == nil {
		return errors.New("Se requiere una solicitud multipart/form-data válida")
	}
	for key := range form.Value {
		if key != "profile" && key != "decoder_hint_json" {
			return fmt.Errorf("Campo multipart no permitido: %s", key)
		}
	}
	for key := range form.File {
		if key != "image" {
			return fmt.Errorf("Archivo multipart no permitido: %s", key)
		}
	}
	return nil
}

func (a *App) persistExtraction(ctx context.Context, actor User, profile extractionProfile, model string, result extractionResult) (string, error) {
	if a.Pool == nil {
		return "", errors.New("base de datos no configurada")
	}
	tx, e := a.Pool.Begin(ctx)
	if e != nil {
		return "", e
	}
	defer tx.Rollback(ctx)

	var id string
	if e = tx.QueryRow(ctx, `INSERT INTO code_extractions(user_id,profile,model) VALUES($1,$2,$3) RETURNING id::text`, nullUUID(actor.ID), string(profile), model).Scan(&id); e != nil {
		return "", e
	}
	for index, code := range result.Codes {
		gs1JSON, marshalErr := json.Marshal(code.GS1)
		if marshalErr != nil {
			return "", marshalErr
		}
		_, e = tx.Exec(ctx, `INSERT INTO code_extraction_results(extraction_id,code_index,symbology,raw_value,status,confidence,source_origin,symbology_confirmed,gs1,printed_sku_or_text,notes)
			VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`,
			id, index, nullStr(derefString(code.Symbology)), nullStr(derefString(code.RawValue)),
			code.Status, code.Confidence, string(code.SourceOrigin), code.SymbologyConfirmed,
			string(gs1JSON), nullStr(derefString(code.PrintedText)), nullStr(derefString(code.Notes)))
		if e != nil {
			return "", e
		}
	}
	if e = tx.Commit(ctx); e != nil {
		return "", e
	}
	return id, nil
}

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
