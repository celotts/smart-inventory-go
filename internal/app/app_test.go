package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

func TestSLA(t *testing.T) {
	if SLADue("CRITICA", time.Unix(0, 0)).Unix() != 4*3600 {
		t.Fatal("sla")
	}
}
func TestCountDiff(t *testing.T) {
	if !CountHasDifferences([]int{1, 1}, []int{1, 0}) {
		t.Fatal("diff")
	}
	if CountHasDifferences([]int{1}, []int{1}) {
		t.Fatal("igual")
	}
}
func TestCSV(t *testing.T) {
	r, e := ParseCSV([]byte("codigo,serie\nEQ-1,S1\n"))
	if e != nil || len(r) != 2 {
		t.Fatal(e)
	}
}
func TestTOTP(t *testing.T) {
	s := NewTOTPSecret()
	c := TOTPCode(s, time.Unix(1700000000, 0))
	if !ValidTOTP(s, c, time.Unix(1700000000, 0)) {
		t.Fatal("totp")
	}
}
func TestDistance(t *testing.T) {
	if DistanceM(20.59, -100.39, 20.59, -100.39) > 1 {
		t.Fatal("dist")
	}
}

func TestEquipmentDuplicateMessage(t *testing.T) {
	if got := equipmentDuplicateMessage(" eq-1 ", "S2", "EQ-1", "S1"); got == "" {
		t.Fatal("código duplicado no detectado")
	}
	if got := equipmentDuplicateMessage("EQ-2", " s1 ", "EQ-1", "S1"); got == "" {
		t.Fatal("serie duplicada no detectada")
	}
	if got := equipmentDuplicateMessage("EQ-2", "S2", "EQ-1", "S1"); got != "" {
		t.Fatalf("falso duplicado: %s", got)
	}
	if got := equipmentDuplicateMessage("ABC", " abc ", "", ""); got == "" {
		t.Fatal("código y serie iguales no detectados")
	}
}

func TestScanRequestAcceptsClientJSON(t *testing.T) {
	req := httptest.NewRequest("POST", "/api/scan", strings.NewReader(`{"code":"EQ-1","status":"INSTALLED","site_id":"site-1","client_event_id":"event-1"}`))
	var in scanRequest
	if err := body(req, &in); err != nil {
		t.Fatalf("decode scan request: %v", err)
	}
	if in.Code != "EQ-1" || in.Status != "INSTALLED" || in.SiteID != "site-1" || in.ClientEventID != "event-1" {
		t.Fatalf("unexpected decoded scan request: %+v", in)
	}
}

func TestCodePreviewPNGFormats(t *testing.T) {
	for _, tc := range []struct {
		value  string
		format string
		width  int
		height int
	}{
		{value: "EQ-001", format: "qr", width: 320, height: 320},
		{value: "EQ-001", format: "code128", width: 640, height: 320},
		{value: "EQ-001", format: "code39", width: 800, height: 320},
		{value: "9789803690205", format: "ean13", width: 640, height: 320},
		{value: "978980369020", format: "ean_13", width: 640, height: 320},
		{value: "036000291452", format: "upca", width: 640, height: 320},
		{value: "03600029145", format: "upc_a", width: 640, height: 320},
		{value: "10012345678902", format: "itf14", width: 640, height: 320},
		{value: "1001234567890", format: "itf", width: 640, height: 320},
	} {
		data, err := codePreviewPNG(tc.value, tc.format)
		if err != nil {
			t.Fatalf("generate %s preview: %v", tc.format, err)
		}
		image, err := png.Decode(bytes.NewReader(data))
		if err != nil {
			t.Fatalf("decode %s preview: %v", tc.format, err)
		}
		if bounds := image.Bounds(); bounds.Dx() != tc.width || bounds.Dy() != tc.height {
			t.Fatalf("%s preview dimensions = %dx%d, want %dx%d", tc.format, bounds.Dx(), bounds.Dy(), tc.width, tc.height)
		}
		// Zona de silencio: los bordes deben ser blancos para que la cámara lea.
		for _, point := range [][2]int{{0, tc.height / 2}, {tc.width - 1, tc.height / 2}, {tc.width / 2, 0}, {tc.width / 2, tc.height - 1}} {
			r, g, b, _ := image.At(point[0], point[1]).RGBA()
			if r+g+b < 0x2f000 {
				t.Fatalf("%s preview lacks quiet zone at %v", tc.format, point)
			}
		}
	}
}

func TestCodePreviewPNGRejectsUnsupportedFormat(t *testing.T) {
	if _, err := codePreviewPNG("EQ-001", "unknown"); err == nil {
		t.Fatal("expected unsupported format error")
	}
}

func TestCodePreviewPNGRejectsBadCheckDigit(t *testing.T) {
	for _, tc := range []struct{ value, format string }{
		{"9789803690204", "ean13"},
		{"036000291453", "upca"},
		{"10012345678903", "itf14"},
		{"97898036902A5", "ean13"},
		{"12345", "upca"},
		{"EQ_001", "code39"},
	} {
		if _, err := codePreviewPNG(tc.value, tc.format); err == nil {
			t.Fatalf("expected error for %s %q", tc.format, tc.value)
		}
	}
}

func TestBuildExtractionPromptResolvesPlaceholders(t *testing.T) {
	hint := "EQ-001"
	prompt, err := buildExtractionPrompt(profileBase, &hint)
	if err != nil {
		t.Fatal(err)
	}
	for _, placeholder := range []string{"{PROFILE}", "{DECODER_HINT_JSON_OR_NULL}", "{ALLOWED_SYMBOLOGIES}"} {
		if strings.Contains(prompt, placeholder) {
			t.Fatalf("unresolved placeholder %s", placeholder)
		}
	}
	hintLine := strings.SplitN(strings.SplitN(prompt, "Dato previo opcional del decodificador", 2)[1], "\n", 2)[0]
	if !strings.Contains(hintLine, `{"raw_value":"EQ-001"}`) {
		t.Fatalf("decoder hint was not reduced to a serialized raw_value: %s", hintLine)
	}
	parsedHint, err := parseDecoderHint(`{"raw_value":"EQ-001","confidence":0.99,"symbology":"CODE_128"}`)
	if err != nil || parsedHint == nil || *parsedHint != "EQ-001" {
		t.Fatalf("decoder hint was not reduced to raw_value: %v, %v", parsedHint, err)
	}
}

type countingVisionClient struct {
	calls int
}

func (c *countingVisionClient) Extract(context.Context, string, []byte) (string, error) {
	c.calls++
	return "", nil
}

func (c *countingVisionClient) Model() string { return "test-vision" }

func TestExtractCodesRejectsInvalidRequestsBeforeModel(t *testing.T) {
	imageBytes, err := codePreviewPNG("EQ-001", "qr")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name       string
		profile    string
		includeImg bool
		imageMIME  string
		imageData  []byte
		wantStatus int
	}{
		{name: "missing image", profile: "BASE", wantStatus: http.StatusBadRequest},
		{name: "invalid profile", profile: "UNKNOWN", includeImg: true, imageMIME: "image/png", wantStatus: http.StatusUnprocessableEntity},
		{name: "mismatched MIME", profile: "BASE", includeImg: true, imageMIME: "image/jpeg", wantStatus: http.StatusUnsupportedMediaType},
		{name: "invalid image bytes", profile: "BASE", includeImg: true, imageMIME: "image/png", imageData: []byte("not an image"), wantStatus: http.StatusUnsupportedMediaType},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requestBody bytes.Buffer
			writer := multipart.NewWriter(&requestBody)
			if err := writer.WriteField("profile", tc.profile); err != nil {
				t.Fatal(err)
			}
			if tc.includeImg {
				header := make(textproto.MIMEHeader)
				header.Set("Content-Disposition", `form-data; name="image"; filename="label.bin"`)
				header.Set("Content-Type", tc.imageMIME)
				part, err := writer.CreatePart(header)
				if err != nil {
					t.Fatal(err)
				}
				data := tc.imageData
				if data == nil {
					data = imageBytes
				}
				if _, err := part.Write(data); err != nil {
					t.Fatal(err)
				}
			}
			if err := writer.Close(); err != nil {
				t.Fatal(err)
			}
			request := httptest.NewRequest(http.MethodPost, "/api/codes/extract", &requestBody)
			request.Header.Set("Content-Type", writer.FormDataContentType())
			model := &countingVisionClient{}
			app := &App{AIOn: true, vision: model}
			response := httptest.NewRecorder()
			app.extractCodes(response, request)
			if response.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d; body=%s", response.Code, tc.wantStatus, response.Body.String())
			}
			if model.calls != 0 {
				t.Fatalf("model called %d times on invalid request", model.calls)
			}
		})
	}
}

func TestDecodeModelExtractionValidatesAndReconciles(t *testing.T) {
	raw := `{"profile_used":"BASE","codes":[{"symbology":"EAN_13","raw_value":"4006381333931","status":"READ","confidence":0.99,"image_confirms_raw_value":true,"symbology_confirmed":true,"gs1":{"gtin":null,"lot":null,"expiry_raw":"251231","expiry_iso":null,"serial":null,"sscc":null},"printed_sku_or_text":null,"notes":null}]}`
	hint := "4006381333931"
	result, err := decodeModelExtraction(raw, profileBase, &hint)
	if err != nil {
		t.Fatal(err)
	}
	code := result.Codes[0]
	if code.SourceOrigin != sourceHybrid || !code.SymbologyConfirmed || code.Confidence != 0.99 {
		t.Fatalf("unexpected reconciliation: %+v", code)
	}
	if code.GS1.ExpiryISO == nil || *code.GS1.ExpiryISO != "2025-12-31" {
		t.Fatalf("expiry_iso not derived from AI 17: %+v", code.GS1)
	}
	badChecksum := strings.Replace(raw, "4006381333931", "4006381333932", 1)
	if _, err := decodeModelExtraction(badChecksum, profileBase, nil); err == nil {
		t.Fatal("invalid EAN-13 check digit was accepted")
	}
	conflictingHint := "OTHER"
	result, err = decodeModelExtraction(raw, profileBase, &conflictingHint)
	if err != nil {
		t.Fatal(err)
	}
	if result.Codes[0].SourceOrigin != sourceImageVision || result.Codes[0].RawValue == nil || *result.Codes[0].RawValue != "4006381333931" {
		t.Fatalf("conflicting hint replaced visual reading: %+v", result.Codes[0])
	}
	if result.Codes[0].Notes == nil || !strings.Contains(*result.Codes[0].Notes, "no coincide") {
		t.Fatalf("hint conflict was not recorded: %+v", result.Codes[0].Notes)
	}
}

func TestDecodeModelExtractionRejectsInvalidSchemaAndCapsConfidence(t *testing.T) {
	missingConfidence := `{"profile_used":"BASE","codes":[{"symbology":null,"raw_value":null,"status":"UNREADABLE","confidence":null,"image_confirms_raw_value":false,"symbology_confirmed":false,"gs1":{"gtin":null,"lot":null,"expiry_raw":null,"expiry_iso":null,"serial":null,"sscc":null},"printed_sku_or_text":null,"notes":null}]}`
	if _, err := decodeModelExtraction(missingConfidence, profileBase, nil); err == nil {
		t.Fatal("null confidence was accepted")
	}
	unconfirmed := `{"profile_used":"BASE","codes":[{"symbology":"QR_CODE","raw_value":"EQ-1","status":"READ","confidence":0.99,"image_confirms_raw_value":true,"symbology_confirmed":false,"gs1":{"gtin":null,"lot":null,"expiry_raw":null,"expiry_iso":null,"serial":null,"sscc":null},"printed_sku_or_text":null,"notes":null}]}`
	result, err := decodeModelExtraction(unconfirmed, profileBase, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.Codes[0].Confidence != 0.5 || result.Codes[0].SourceOrigin != sourceImageVision {
		t.Fatalf("confidence cap or source origin not enforced: %+v", result.Codes[0])
	}
}

func TestExtractionImageAndGS1Validation(t *testing.T) {
	imageBytes, err := codePreviewPNG("EQ-001", "qr")
	if err != nil {
		t.Fatal(err)
	}
	if mimeType, err := validateExtractionImage(imageBytes, "image/png"); err != nil || mimeType != "image/png" {
		t.Fatalf("valid PNG rejected: mime=%q err=%v", mimeType, err)
	}
	if _, err := validateExtractionImage(nil, "image/png"); err == nil {
		t.Fatal("empty image accepted")
	}
	if _, err := validateExtractionImage(imageBytes, "image/jpeg"); err == nil {
		t.Fatal("MIME/content mismatch accepted")
	}
	if !validGTIN("4006381333931", 13) || validGTIN("4006381333932", 13) {
		t.Fatal("EAN-13 check digit validation failed")
	}
	if got, err := gs1ExpiryISO("251231"); err != nil || got != "2025-12-31" {
		t.Fatalf("expiry conversion = %q, %v", got, err)
	}
	if got, err := gs1ExpiryISO("240200"); err != nil || got != "2024-02-29" {
		t.Fatalf("GS1 day 00 conversion = %q, %v", got, err)
	}
	if _, err := gs1ExpiryISO("260229"); err == nil {
		t.Fatal("invalid calendar date accepted")
	}
}

func TestOllamaVisionRequestContainsPromptAndImage(t *testing.T) {
	imageBytes := []byte("image fixture")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/chat" {
			t.Fatalf("request path = %s", r.URL.Path)
		}
		var payload struct {
			Model    string `json:"model"`
			Messages []struct {
				Content string   `json:"content"`
				Images  []string `json:"images"`
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		if payload.Model != "qwen3.5:4b" || len(payload.Messages) != 1 || !strings.Contains(payload.Messages[0].Content, "Perfil activo") {
			t.Fatalf("prompt and model missing from Ollama payload: %+v", payload)
		}
		if len(payload.Messages[0].Images) != 1 {
			t.Fatalf("images in multimodal payload = %d", len(payload.Messages[0].Images))
		}
		decoded, err := base64.StdEncoding.DecodeString(payload.Messages[0].Images[0])
		if err != nil || !bytes.Equal(decoded, imageBytes) {
			t.Fatal("image bytes were not included in Ollama payload")
		}
		_, _ = io.WriteString(w, `{"message":{"content":"{}"}}`)
	}))
	defer server.Close()

	client := newOllamaVisionClient(server.URL, "qwen3.5:4b")
	client.client = server.Client()
	if _, err := client.Extract(context.Background(), "Perfil activo: BASE", imageBytes); err != nil {
		t.Fatal(err)
	}
}
