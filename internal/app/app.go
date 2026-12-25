package app

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"database/sql"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/boombuler/barcode"
	"github.com/boombuler/barcode/code128"
	"github.com/boombuler/barcode/code39"
	"github.com/boombuler/barcode/ean"
	"github.com/boombuler/barcode/qr"
	"github.com/boombuler/barcode/twooffive"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"
)

type App struct {
	Pool   *pgxpool.Pool
	Secret string
	AIOn   bool
	vision visionClient
}
type User struct {
	ID, Email, Name, Role string
}
type ctxKey string

const userKey ctxKey = "user"

func New(pool *pgxpool.Pool) *App {
	s := os.Getenv("JWT_SECRET")
	if s == "" {
		s = "dev-secret-cambiar-en-produccion"
	}
	ollamaURL := os.Getenv("OLLAMA_BASE_URL")
	if ollamaURL == "" {
		ollamaURL = "http://localhost:11434"
	}
	visionModel := os.Getenv("OLLAMA_VISION_MODEL")
	if visionModel == "" {
		visionModel = "qwen3.5:4b"
	}
	return &App{
		Pool:   pool,
		Secret: s,
		AIOn:   os.Getenv("AI_ENABLED") == "true",
		vision: newOllamaVisionClient(ollamaURL, visionModel),
	}
}
func (a *App) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { write(w, 200, map[string]any{"status": "ok"}) })
	mux.HandleFunc("POST /api/auth/login", a.login)
	mux.Handle("GET /api/me", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { write(w, 200, user(r)) })))
	mux.Handle("GET /api/dashboard", a.auth(http.HandlerFunc(a.dashboard)))
	mux.Handle("GET /api/stock", a.auth(http.HandlerFunc(a.stock)))
	mux.Handle("GET /api/duplicates", a.auth(http.HandlerFunc(a.duplicates)))
	mux.Handle("GET /api/movements", a.auth(http.HandlerFunc(a.movements)))
	mux.Handle("GET /api/audit", a.auth(http.HandlerFunc(a.auditList)))
	mux.Handle("POST /api/code-preview", a.auth(http.HandlerFunc(a.codePreview)))
	mux.Handle("POST /api/codes/extract", a.auth(http.HandlerFunc(a.extractCodes)))
	mux.Handle("POST /api/scan/resolve", a.auth(http.HandlerFunc(a.scanResolve)))
	mux.Handle("POST /api/scan", a.auth(http.HandlerFunc(a.scan)))
	mux.Handle("POST /api/equipment/import", a.auth(http.HandlerFunc(a.importCSV)))
	mux.Handle("GET /api/equipment/export.csv", a.auth(http.HandlerFunc(a.exportCSV)))
	mux.Handle("GET /api/equipment/template.csv", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/csv")
		io.WriteString(w, "codigo,serie,modelo_sku,sede,sububicacion,estado,codigo_responsable,codigo_cliente,valor_libro\nEQ-001,SERIE1,CAM-01,Matriz,Almacén,IN_WAREHOUSE,,CLI-000,1500.00\n")
	})))
	mux.Handle("POST /api/counts", a.auth(http.HandlerFunc(a.createCount)))
	mux.Handle("GET /api/counts", a.auth(http.HandlerFunc(a.listCounts)))
	mux.Handle("POST /api/counts/{id}/lines", a.auth(http.HandlerFunc(a.countLine)))
	mux.Handle("POST /api/counts/{id}/close", a.auth(http.HandlerFunc(a.closeCount)))
	mux.Handle("POST /api/incidents/{id}/close", a.auth(http.HandlerFunc(a.closeIncident)))
	mux.Handle("POST /api/mfa/enroll", a.auth(http.HandlerFunc(a.mfaEnroll)))
	mux.Handle("POST /api/mfa/verify", a.auth(http.HandlerFunc(a.mfaVerify)))
	mux.Handle("GET /api/ai/status", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		write(w, 200, map[string]any{"enabled": a.AIOn, "message": "IA apagada por defecto; el inventario funciona sin IA"})
	})))
	mux.Handle("GET /api/clients/lookup", a.auth(http.HandlerFunc(a.clientLookup)))
	mux.Handle("GET /api/responsibles/lookup", a.auth(http.HandlerFunc(a.responsibleLookup)))
	for _, res := range []string{"users", "sites", "sublocations", "products", "clients", "responsibles", "equipment", "incidents"} {
		res := res
		mux.Handle("GET /api/"+res, a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.list(w, r, res) })))
		mux.Handle("POST /api/"+res, a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.create(w, r, res) })))
		mux.Handle("PUT /api/"+res+"/{id}", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.update(w, r, res) })))
		mux.Handle("DELETE /api/"+res+"/{id}", a.auth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.del(w, r, res) })))
	}
}
func write(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}
func err(w http.ResponseWriter, code int, msg string) {
	write(w, code, map[string]any{"error": msg})
}
func body(r *http.Request, v any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 2<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil && err != io.EOF {
		return err
	}
	return nil
}
func user(r *http.Request) User { u, _ := r.Context().Value(userKey).(User); return u }
func (a *App) token(u User) string {
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	p, _ := json.Marshal(map[string]any{"sub": u.ID, "email": u.Email, "name": u.Name, "role": u.Role, "exp": time.Now().Add(12 * time.Hour).Unix()})
	pl := base64.RawURLEncoding.EncodeToString(p)
	m := hmac.New(sha256.New, []byte(a.Secret))
	m.Write([]byte(h + "." + pl))
	return h + "." + pl + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}
func (a *App) auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		parts := strings.Split(t, ".")
		if len(parts) != 3 {
			err(w, 401, "Tu sesión expiró. Inicia sesión de nuevo.")
			return
		}
		m := hmac.New(sha256.New, []byte(a.Secret))
		m.Write([]byte(parts[0] + "." + parts[1]))
		if !hmac.Equal([]byte(base64.RawURLEncoding.EncodeToString(m.Sum(nil))), []byte(parts[2])) {
			err(w, 401, "Tu sesión expiró. Inicia sesión de nuevo.")
			return
		}
		b, e := base64.RawURLEncoding.DecodeString(parts[1])
		if e != nil {
			err(w, 401, "Tu sesión expiró. Inicia sesión de nuevo.")
			return
		}
		var c struct {
			Sub, Email, Name, Role string
			Exp                    int64
		}
		json.Unmarshal(b, &c)
		if time.Now().Unix() > c.Exp {
			err(w, 401, "Tu sesión expiró. Inicia sesión de nuevo.")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey, User{c.Sub, c.Email, c.Name, c.Role})))
	})
}
func (a *App) login(w http.ResponseWriter, r *http.Request) {
	var in struct{ Email, Password, MFA string }
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	in.Email = strings.TrimSpace(in.Email)
	in.Password = strings.TrimSpace(in.Password)
	in.MFA = strings.TrimSpace(in.MFA)
	if in.Email == "" || in.Password == "" {
		err(w, 400, "Correo y contraseña son requeridos")
		return
	}
	var id, email, name, hash, role string
	var mfa bool
	var secret sql.NullString
	e := a.Pool.QueryRow(r.Context(), `SELECT id::text,email,name,password_hash,role,mfa_enabled,mfa_secret FROM users WHERE lower(email)=lower($1) AND active`, in.Email).Scan(&id, &email, &name, &hash, &role, &mfa, &secret)
	if errors.Is(e, pgx.ErrNoRows) {
		err(w, 401, "Correo o contraseña incorrectos")
		return
	}
	if e != nil {
		err(w, 500, "No se pudo iniciar sesión")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(in.Password)) != nil {
		err(w, 401, "Correo o contraseña incorrectos")
		return
	}
	if mfa && !ValidTOTP(secret.String, in.MFA, time.Now()) {
		err(w, 401, "Código MFA incorrecto o faltante")
		return
	}
	u := User{id, strings.ToLower(email), name, role}
	a.audit(r, u, "login", "Inicio de sesión")
	write(w, 200, map[string]any{"token": a.token(u), "user": u})
}
func (a *App) audit(r *http.Request, u User, action, detail string) {
	var prev string
	a.Pool.QueryRow(r.Context(), `SELECT hash FROM audit_logs ORDER BY created_at DESC LIMIT 1`).Scan(&prev)
	h := sha256.Sum256([]byte(prev + u.Email + action + detail + time.Now().String()))
	a.Pool.Exec(r.Context(), `INSERT INTO audit_logs(user_id,user_email,action,detail,ip,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,$7)`, nullUUID(u.ID), u.Email, action, detail, r.RemoteAddr, prev, hex.EncodeToString(h[:]))
}
func nullUUID(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func rows(ctx context.Context, a *App, q string, args ...any) ([]map[string]any, error) {
	rs, e := a.Pool.Query(ctx, q, args...)
	if e != nil {
		return nil, e
	}
	defer rs.Close()
	out := []map[string]any{}
	fds := rs.FieldDescriptions()
	for rs.Next() {
		vals, e := rs.Values()
		if e != nil {
			return nil, e
		}
		m := map[string]any{}
		for i, fd := range fds {
			v := vals[i]
			switch x := v.(type) {
			case [16]byte:
				v = fmt.Sprintf("%x-%x-%x-%x-%x", x[0:4], x[4:6], x[6:8], x[8:10], x[10:16])
			case time.Time:
				v = x.Format(time.RFC3339)
			}
			m[string(fd.Name)] = v
		}
		out = append(out, m)
	}
	return out, rs.Err()
}
func (a *App) list(w http.ResponseWriter, r *http.Request, res string) {
	q := map[string]string{
		"users":        `SELECT id,email,name,role,active,mfa_enabled,created_at FROM users ORDER BY name`,
		"sites":        `SELECT * FROM sites ORDER BY name`,
		"sublocations": `SELECT s.*,si.name site_name FROM sublocations s JOIN sites si ON si.id=s.site_id ORDER BY si.name,s.name`,
		"products":     `SELECT * FROM products ORDER BY name`,
		"clients":      `SELECT * FROM clients ORDER BY code`,
		"responsibles": `SELECT * FROM responsibles ORDER BY code`,
		"equipment":    `SELECT e.*,p.name product_name,p.sku,si.name site_name,sub.name sublocation_name,coalesce(c.name,e.client_name) client_name,coalesce(r.name,e.responsible) responsible FROM equipment e LEFT JOIN products p ON p.id=e.product_id LEFT JOIN sites si ON si.id=e.site_id LEFT JOIN sublocations sub ON sub.id=e.sublocation_id LEFT JOIN clients c ON c.code=e.client_code LEFT JOIN responsibles r ON r.code=e.responsible_code ORDER BY e.created_at,e.code LIMIT 1000`,
		"incidents":    `SELECT i.*,e.code equipment_code FROM incidents i LEFT JOIN equipment e ON e.id=i.equipment_id ORDER BY i.created_at DESC LIMIT 500`,
	}[res]
	out, e := rows(r.Context(), a, q)
	if e != nil {
		err(w, 500, "No se pudo consultar")
		return
	}
	write(w, 200, out)
}

var fields = map[string][]string{
	"users": {"email", "name", "role", "active"}, "sites": {"name", "address", "city", "lat", "lng", "radius_m", "active"},
	"sublocations": {"site_id", "name"}, "products": {"sku", "name", "brand", "category", "min_stock", "book_value_cents"},
	"clients":      {"code", "name", "phone", "email", "active"},
	"responsibles": {"code", "name", "phone", "email", "active"},
	"equipment":    {"code", "serial", "product_id", "site_id", "sublocation_id", "status", "responsible_code", "responsible", "client_code", "client_name", "notes", "book_value_cents"},
	"incidents":    {"equipment_id", "title", "description", "severity", "status", "assigned_to"},
}

func (a *App) create(w http.ResponseWriter, r *http.Request, res string) {
	if user(r).Role == "LECTURA" {
		err(w, 403, "Tu rol es solo lectura")
		return
	}
	var in map[string]any
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	if res == "users" {
		if user(r).Role != "ADMIN" {
			err(w, 403, "Solo administración crea usuarios")
			return
		}
		pw, _ := in["password"].(string)
		if len(pw) < 10 {
			err(w, 400, "La contraseña debe tener al menos 10 caracteres")
			return
		}
		h, _ := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
		var id string
		e := a.Pool.QueryRow(r.Context(), `INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id::text`, in["email"], in["name"], string(h), strOr(in["role"], "OPERADOR")).Scan(&id)
		if e != nil {
			err(w, 400, "No se pudo crear: revisa correo único")
			return
		}
		a.audit(r, user(r), "usuario_creado", fmt.Sprint(in["email"]))
		write(w, 201, map[string]any{"id": id})
		return
	}
	if res == "equipment" {
		code := strings.TrimSpace(strOr(in["code"], ""))
		serial := strings.TrimSpace(strOr(in["serial"], ""))
		if code == "" {
			err(w, 400, "El código del equipo es obligatorio")
			return
		}
		status := strOr(in["status"], "IN_WAREHOUSE")
		if !validEquipmentStatus(status) {
			err(w, 400, "Estado inválido")
			return
		}
		in["status"] = status
		if e := a.resolveEquipmentCatalog(r.Context(), in); e != nil {
			err(w, 400, e.Error())
			return
		}
		cc, cn, ce := a.resolveClient(r.Context(), strOr(in["client_code"], ""), status)
		if ce != nil {
			err(w, 400, ce.Error())
			return
		}
		in["client_code"], in["client_name"] = cc, cn
		rc, rn, re := a.resolveResponsible(r.Context(), strOr(in["responsible_code"], ""))
		if re != nil {
			err(w, 400, re.Error())
			return
		}
		in["responsible_code"], in["responsible"] = nullStr(rc), rn
		msg, e := a.checkEquipmentDuplicate(r.Context(), code, serial, "")
		if e != nil {
			err(w, 500, "No se pudo verificar si el equipo ya existe")
			return
		}
		if msg != "" {
			err(w, 409, msg)
			return
		}
		in["code"] = code
		in["serial"] = serial
	}
	if res == "incidents" {
		in["sla_due_at"] = SLADue(strOr(in["severity"], "MEDIA"), time.Now())
		cols := append(append([]string{}, fields[res]...), "sla_due_at", "created_by")
		in["created_by"] = user(r).ID
		a.insert(w, r, res, cols, in)
		return
	}
	a.insert(w, r, res, fields[res], in)
}

func normalizeEquipmentCode(v string) string {
	return strings.ToLower(strings.TrimSpace(v))
}

func equipmentDuplicateMessage(code, serial, existingCode, existingSerial string) string {
	nc, ns := normalizeEquipmentCode(code), normalizeEquipmentCode(serial)
	ec, es := normalizeEquipmentCode(existingCode), normalizeEquipmentCode(existingSerial)
	if nc != "" && ns != "" && nc == ns {
		return "Código y serie son iguales. Revisa si escaneaste dos veces el mismo código."
	}
	if nc != "" && (nc == ec || nc == es) {
		return fmt.Sprintf("Ese código ya existe en el equipo %s. No se puede registrar otra vez.", existingCode)
	}
	if ns != "" && (ns == es || ns == ec) {
		return fmt.Sprintf("Esa serie ya existe en el equipo %s. No se puede registrar otra vez.", existingCode)
	}
	return ""
}

func (a *App) checkEquipmentDuplicate(ctx context.Context, code, serial, excludeID string) (string, error) {
	if msg := equipmentDuplicateMessage(code, serial, "", ""); msg != "" {
		return msg, nil
	}
	var existingCode, existingSerial string
	e := a.Pool.QueryRow(ctx, `SELECT code,coalesce(serial,'') FROM equipment WHERE ($3='' OR id::text<>$3) AND (lower(code)=lower($1) OR ($2<>'' AND lower(coalesce(serial,''))=lower($2)) OR ($2<>'' AND lower(code)=lower($2)) OR lower(coalesce(serial,''))=lower($1)) LIMIT 1`, code, serial, excludeID).Scan(&existingCode, &existingSerial)
	if e != nil {
		if strings.Contains(e.Error(), "no rows in result set") {
			return "", nil
		}
		return "", e
	}
	msg := equipmentDuplicateMessage(code, serial, existingCode, existingSerial)
	if msg == "" {
		msg = "Ese código o serie ya existe. No se puede registrar otra vez."
	}
	return msg, nil
}

func strOr(v any, d string) string {
	if s, ok := v.(string); ok && s != "" {
		return s
	}
	return d
}

// resolveEquipmentCatalog exige modelo, sede y sububicación registrados en la BD,
// y verifica que la sububicación pertenezca a la sede elegida.
func (a *App) resolveEquipmentCatalog(ctx context.Context, in map[string]any) error {
	pid := strings.TrimSpace(strOr(in["product_id"], ""))
	sid := strings.TrimSpace(strOr(in["site_id"], ""))
	sub := strings.TrimSpace(strOr(in["sublocation_id"], ""))
	if pid == "" || sid == "" || sub == "" {
		return fmt.Errorf("modelo, sede y sububicación son obligatorios")
	}
	var dbProduct, dbSite, dbSub string
	if e := a.Pool.QueryRow(ctx, `SELECT id::text FROM products WHERE id=$1`, pid).Scan(&dbProduct); e != nil {
		return fmt.Errorf("modelo no registrado")
	}
	if e := a.Pool.QueryRow(ctx, `SELECT id::text FROM sites WHERE id=$1`, sid).Scan(&dbSite); e != nil {
		return fmt.Errorf("sede no registrada")
	}
	var subSite string
	if e := a.Pool.QueryRow(ctx, `SELECT id::text,site_id::text FROM sublocations WHERE id=$1`, sub).Scan(&dbSub, &subSite); e != nil {
		return fmt.Errorf("sububicación no registrada")
	}
	if subSite != dbSite {
		return fmt.Errorf("la sububicación no pertenece a la sede seleccionada")
	}
	in["product_id"], in["site_id"], in["sublocation_id"] = dbProduct, dbSite, dbSub
	return nil
}

// resolveClient exige un código registrado y devuelve los datos del cliente desde la BD.
// El depósito interno (is_internal) solo es válido para equipos no instalados.
func (a *App) resolveClient(ctx context.Context, code, status string) (dbCode, name string, e error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", "", fmt.Errorf("el código de cliente es obligatorio")
	}
	var internal bool
	e = a.Pool.QueryRow(ctx, `SELECT code,name,is_internal FROM clients WHERE lower(code)=lower($1) AND active`, code).Scan(&dbCode, &name, &internal)
	if errors.Is(e, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("código de cliente no registrado: %s", code)
	}
	if e != nil {
		return "", "", fmt.Errorf("no se pudo verificar el cliente")
	}
	if internal && status == "INSTALLED" {
		return "", "", fmt.Errorf("un equipo instalado debe tener un cliente real, no el depósito interno")
	}
	return dbCode, name, nil
}

// resolveResponsible valida el código contra la tabla de responsables si se proporciona.
// Vacío significa equipo sin responsable asignado; nunca se guarda texto libre.
func (a *App) resolveResponsible(ctx context.Context, code string) (dbCode, name string, e error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", "", nil
	}
	e = a.Pool.QueryRow(ctx, `SELECT code,name FROM responsibles WHERE lower(code)=lower($1) AND active`, code).Scan(&dbCode, &name)
	if errors.Is(e, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("código de responsable no registrado: %s", code)
	}
	if e != nil {
		return "", "", fmt.Errorf("no se pudo verificar el responsable")
	}
	return dbCode, name, nil
}

func validEquipmentStatus(s string) bool {
	return map[string]bool{"IN_WAREHOUSE": true, "INSTALLED": true, "IN_REPAIR": true, "RETIRED": true}[s]
}

func (a *App) catalogLookup(table, cols, label string, w http.ResponseWriter, r *http.Request) {
	code := strings.TrimSpace(r.URL.Query().Get("code"))
	if code == "" {
		err(w, 400, "Indica el código de "+label)
		return
	}
	out, e := rows(r.Context(), a, fmt.Sprintf(`SELECT %s FROM %s WHERE lower(code)=lower($1) AND active`, cols, table), code)
	if e != nil {
		err(w, 500, "No se pudo consultar "+label)
		return
	}
	if len(out) == 0 {
		err(w, 404, "Código de "+label+" no registrado: "+code)
		return
	}
	write(w, 200, out[0])
}

func (a *App) clientLookup(w http.ResponseWriter, r *http.Request) {
	a.catalogLookup("clients", "code,name,phone,email,active,is_internal", "cliente", w, r)
}

func (a *App) responsibleLookup(w http.ResponseWriter, r *http.Request) {
	a.catalogLookup("responsibles", "code,name,phone,email,active", "responsable", w, r)
}
func (a *App) insert(w http.ResponseWriter, r *http.Request, res string, cols []string, in map[string]any) {
	use := []string{}
	for _, c := range cols {
		if _, ok := in[c]; ok {
			use = append(use, c)
		}
	}
	if len(use) == 0 {
		err(w, 400, "Nada que guardar")
		return
	}
	ph, args := []string{}, []any{}
	for i, c := range use {
		ph = append(ph, "$"+strconv.Itoa(i+1))
		v := in[c]
		if s, ok := v.(string); ok && s == "" && (strings.HasSuffix(c, "_id") || c == "client_code" || c == "responsible_code") {
			v = nil
		}
		args = append(args, v)
	}
	var id string
	e := a.Pool.QueryRow(r.Context(), fmt.Sprintf(`INSERT INTO %s(%s) VALUES(%s) RETURNING id::text`, res, strings.Join(use, ","), strings.Join(ph, ",")), args...).Scan(&id)
	if e != nil {
		err(w, 400, "No se pudo guardar: revisa datos únicos y referencias")
		return
	}
	a.audit(r, user(r), res+"_creado", id)
	write(w, 201, map[string]any{"id": id})
}
func (a *App) update(w http.ResponseWriter, r *http.Request, res string) {
	if user(r).Role == "LECTURA" {
		err(w, 403, "Tu rol es solo lectura")
		return
	}
	var in map[string]any
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	if res == "equipment" {
		var code, serial, cc, rc, status, pid, sid, sub string
		if e := a.Pool.QueryRow(r.Context(), `SELECT code,coalesce(serial,''),coalesce(client_code,''),coalesce(responsible_code,''),status,coalesce(product_id::text,''),coalesce(site_id::text,''),coalesce(sublocation_id::text,'') FROM equipment WHERE id=$1`, r.PathValue("id")).Scan(&code, &serial, &cc, &rc, &status, &pid, &sid, &sub); e != nil {
			err(w, 404, "No encontrado")
			return
		}
		if v, ok := in["product_id"]; ok {
			pid = strOr(v, "")
		}
		if v, ok := in["site_id"]; ok {
			sid = strOr(v, "")
		}
		if v, ok := in["sublocation_id"]; ok {
			sub = strOr(v, "")
		}
		in["product_id"], in["site_id"], in["sublocation_id"] = pid, sid, sub
		if e := a.resolveEquipmentCatalog(r.Context(), in); e != nil {
			err(w, 400, e.Error())
			return
		}
		if v, ok := in["client_code"]; ok {
			cc = strOr(v, "")
		}
		if v, ok := in["status"]; ok {
			status = strOr(v, "")
		}
		if !validEquipmentStatus(status) {
			err(w, 400, "Estado inválido")
			return
		}
		newCode, newName, ce := a.resolveClient(r.Context(), cc, status)
		if ce != nil {
			err(w, 400, ce.Error())
			return
		}
		in["client_code"], in["client_name"] = newCode, newName
		if v, ok := in["responsible_code"]; ok {
			rc = strOr(v, "")
		}
		newRC, newRN, re := a.resolveResponsible(r.Context(), rc)
		if re != nil {
			err(w, 400, re.Error())
			return
		}
		in["responsible_code"], in["responsible"] = nullStr(newRC), newRN
		if v, ok := in["code"]; ok {
			code = strings.TrimSpace(strOr(v, ""))
			in["code"] = code
		}
		if v, ok := in["serial"]; ok {
			serial = strings.TrimSpace(strOr(v, ""))
			in["serial"] = serial
		}
		if code == "" {
			err(w, 400, "El código del equipo es obligatorio")
			return
		}
		msg, e := a.checkEquipmentDuplicate(r.Context(), code, serial, r.PathValue("id"))
		if e != nil {
			err(w, 500, "No se pudo verificar si el equipo ya existe")
			return
		}
		if msg != "" {
			err(w, 409, msg)
			return
		}
	}
	sets, args := []string{}, []any{}
	for _, c := range fields[res] {
		if v, ok := in[c]; ok {
			if s, ok := v.(string); ok && s == "" && (strings.HasSuffix(c, "_id") || c == "client_code" || c == "responsible_code") {
				v = nil
			}
			args = append(args, v)
			sets = append(sets, fmt.Sprintf("%s=$%d", c, len(args)))
		}
	}
	if len(sets) == 0 {
		err(w, 400, "Nada que actualizar")
		return
	}
	args = append(args, r.PathValue("id"))
	ct, e := a.Pool.Exec(r.Context(), fmt.Sprintf(`UPDATE %s SET %s WHERE id=$%d`, res, strings.Join(sets, ","), len(args)), args...)
	if e != nil || ct.RowsAffected() == 0 {
		err(w, 404, "No encontrado")
		return
	}
	if res == "clients" {
		if name, ok := in["name"]; ok {
			a.Pool.Exec(r.Context(), `UPDATE equipment SET client_name=$1 WHERE client_code=(SELECT code FROM clients WHERE id=$2)`, name, r.PathValue("id"))
		}
	}
	if res == "responsibles" {
		if name, ok := in["name"]; ok {
			a.Pool.Exec(r.Context(), `UPDATE equipment SET responsible=$1 WHERE responsible_code=(SELECT code FROM responsibles WHERE id=$2)`, name, r.PathValue("id"))
		}
	}
	a.audit(r, user(r), res+"_actualizado", r.PathValue("id"))
	write(w, 200, map[string]any{"ok": true})
}
func (a *App) del(w http.ResponseWriter, r *http.Request, res string) {
	if user(r).Role != "ADMIN" {
		err(w, 403, "Solo administración elimina")
		return
	}
	ct, e := a.Pool.Exec(r.Context(), fmt.Sprintf(`DELETE FROM %s WHERE id=$1`, res), r.PathValue("id"))
	if e != nil || ct.RowsAffected() == 0 {
		err(w, 404, "No encontrado o tiene historial")
		return
	}
	a.audit(r, user(r), res+"_eliminado", r.PathValue("id"))
	write(w, 200, map[string]any{"ok": true})
}
func (a *App) dashboard(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT (SELECT count(*) FROM equipment) equipment,(SELECT count(*) FROM equipment WHERE status='INSTALLED') installed,(SELECT count(*) FROM equipment WHERE status='IN_WAREHOUSE') warehouse,(SELECT count(*) FROM equipment WHERE status='IN_REPAIR') repair,(SELECT count(*) FROM incidents WHERE status<>'CLOSED') open_incidents,(SELECT coalesce(sum(book_value_cents),0) FROM equipment) book_value_cents,(SELECT count(*) FROM products p WHERE (SELECT count(*) FROM equipment e WHERE e.product_id=p.id AND e.status='IN_WAREHOUSE')<p.min_stock) below_min`)
	if e != nil || len(out) == 0 {
		err(w, 500, "No se pudo cargar dashboard")
		return
	}
	write(w, 200, out[0])
}
func (a *App) stock(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT si.name site,coalesce(sub.name,'') sublocation,e.status,count(*) qty,coalesce(sum(e.book_value_cents),0) book_value_cents FROM equipment e LEFT JOIN sites si ON si.id=e.site_id LEFT JOIN sublocations sub ON sub.id=e.sublocation_id GROUP BY si.name,sub.name,e.status ORDER BY si.name,sub.name,e.status`)
	if e != nil {
		err(w, 500, "No se pudo consultar existencias")
		return
	}
	write(w, 200, out)
}
func (a *App) duplicates(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT serial,count(*) qty,string_agg(code,', ') codes FROM equipment WHERE serial<>'' GROUP BY serial HAVING count(*)>1`)
	if e != nil {
		err(w, 500, "No se pudo consultar duplicados")
		return
	}
	write(w, 200, out)
}
func (a *App) movements(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT m.*,e.code,u.email user_email FROM movements m LEFT JOIN equipment e ON e.id=m.equipment_id LEFT JOIN users u ON u.id=m.user_id ORDER BY m.created_at DESC LIMIT 500`)
	if e != nil {
		err(w, 500, "No se pudo consultar movimientos")
		return
	}
	write(w, 200, out)
}
func (a *App) auditList(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT id,user_email,action,detail,ip,created_at FROM audit_logs ORDER BY created_at DESC LIMIT 500`)
	if e != nil {
		err(w, 500, "No se pudo consultar auditoría")
		return
	}
	write(w, 200, out)
}
func (a *App) scanResolve(w http.ResponseWriter, r *http.Request) {
	var in struct{ Code string }
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	out, e := rows(r.Context(), a, `SELECT e.*,p.name product_name,si.name site_name FROM equipment e LEFT JOIN products p ON p.id=e.product_id LEFT JOIN sites si ON si.id=e.site_id WHERE e.code=$1 OR e.serial=$1 LIMIT 1`, strings.TrimSpace(in.Code))
	if e != nil {
		err(w, 500, "No se pudo buscar código")
		return
	}
	if len(out) == 0 {
		err(w, 404, "Código no encontrado")
		return
	}
	write(w, 200, out[0])
}
func DistanceM(lat1, lng1, lat2, lng2 float64) float64 {
	p := math.Pi / 180
	h := math.Sin((lat2-lat1)*p/2)*math.Sin((lat2-lat1)*p/2) + math.Cos(lat1*p)*math.Cos(lat2*p)*math.Sin((lng2-lng1)*p/2)*math.Sin((lng2-lng1)*p/2)
	return 12742000 * math.Asin(math.Sqrt(h))
}

type scanRequest struct {
	Code          string   `json:"code"`
	Status        string   `json:"status"`
	SiteID        string   `json:"site_id"`
	SublocationID string   `json:"sublocation_id"`
	ClientEventID string   `json:"client_event_id"`
	Notes         string   `json:"notes"`
	Lat           *float64 `json:"lat"`
	Lng           *float64 `json:"lng"`
}

type codePreviewRequest struct {
	Value  string `json:"value"`
	Format string `json:"format"`
}

// gs1CheckDigit calcula el dígito de control GS1 (EAN-13, UPC-A e ITF-14)
// sobre los dígitos de datos, sin incluir el dígito de control.
func gs1CheckDigit(data string) int {
	sum := 0
	for i := 0; i < len(data); i++ {
		d := int(data[len(data)-1-i] - '0')
		if i%2 == 0 {
			sum += d * 3
		} else {
			sum += d
		}
	}
	return (10 - sum%10) % 10
}

// completeGS1 valida un código GS1 de total dígitos: si trae un dígito menos
// agrega el dígito de control; si trae todos, verifica que el control cuadre.
func completeGS1(value string, total int, label string) (string, error) {
	for _, c := range value {
		if c < '0' || c > '9' {
			return "", fmt.Errorf("El código %s solo acepta números", label)
		}
	}
	switch len(value) {
	case total - 1:
		return value + strconv.Itoa(gs1CheckDigit(value)), nil
	case total:
		if int(value[total-1]-'0') != gs1CheckDigit(value[:total-1]) {
			return "", fmt.Errorf("El dígito de control del código %s no cuadra; revisa el código", label)
		}
		return value, nil
	default:
		return "", fmt.Errorf("El código %s debe tener %d dígitos (o %d sin dígito de control)", label, total, total-1)
	}
}

func normalizeCodeFormat(format string) string {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "qr", "qr_code", "qrcode":
		return "qr"
	case "code128", "code_128":
		return "code128"
	case "code39", "code_39":
		return "code39"
	case "ean13", "ean_13", "ean-13":
		return "ean13"
	case "upca", "upc_a", "upc-a":
		return "upca"
	case "itf14", "itf_14", "itf-14", "itf":
		return "itf14"
	default:
		return ""
	}
}

func codePreviewPNG(value, format string) ([]byte, error) {
	value = strings.TrimSpace(value)
	if value == "" || len(value) > 512 {
		return nil, errors.New("El código debe tener entre 1 y 512 caracteres")
	}
	var generated barcode.Barcode
	width, height := 640, 320
	var e error
	switch normalizeCodeFormat(format) {
	case "qr":
		width, height = 320, 320
		generated, e = qr.Encode(value, qr.M, qr.Auto)
	case "code128":
		generated, e = code128.Encode(value)
	case "code39":
		width = 800
		generated, e = code39.Encode(strings.ToUpper(value), false, false)
		if e != nil {
			return nil, errors.New("El código Code 39 solo acepta letras mayúsculas, números y - . espacio $ / + %")
		}
	case "ean13":
		var full string
		full, e = completeGS1(value, 13, "EAN-13")
		if e == nil {
			generated, e = ean.Encode(full)
		}
	case "upca":
		var full string
		full, e = completeGS1(value, 12, "UPC-A")
		if e == nil {
			// UPC-A se codifica como EAN-13 con cero inicial.
			generated, e = ean.Encode("0" + full)
		}
	case "itf14":
		var full string
		full, e = completeGS1(value, 14, "ITF-14")
		if e == nil {
			generated, e = twooffive.Encode(full, true)
		}
	default:
		return nil, errors.New("Formato de código no soportado")
	}
	if e != nil {
		return nil, e
	}
	var output bytes.Buffer
	if e = png.Encode(&output, renderBarcodeWithQuietZone(generated, width, height)); e != nil {
		return nil, e
	}
	return output.Bytes(), nil
}

// renderBarcodeWithQuietZone dibuja el código centrado sobre fondo blanco,
// con zona de silencio amplia y escala entera de módulos. Sin zona de
// silencio y con escala fraccionaria, EAN-13/UPC-A/Code 39/ITF-14 generados
// no se leen con la cámara aunque el código sea válido.
func renderBarcodeWithQuietZone(generated barcode.Barcode, width, height int) image.Image {
	bounds := generated.Bounds()
	srcW, srcH := bounds.Dx(), bounds.Dy()
	if srcW < 1 {
		srcW = 1
	}
	if srcH < 1 {
		srcH = 1
	}
	const quiet = 48
	scaleX := (width - 2*quiet) / srcW
	if scaleX < 1 {
		scaleX = 1
	}
	scaleY := (height - 2*quiet) / srcH
	if scaleY < 1 {
		scaleY = 1
	}
	// QR conserva módulos cuadrados; en 1D la altura se estira.
	if srcW == srcH {
		if scaleY < scaleX {
			scaleX = scaleY
		} else {
			scaleY = scaleX
		}
	}
	drawW, drawH := srcW*scaleX, srcH*scaleY
	if drawW > width {
		drawW = width
	}
	if drawH > height {
		drawH = height
	}
	offsetX := (width - drawW) / 2
	offsetY := (height - drawH) / 2
	canvas := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	black := &image.Uniform{C: color.Black}
	for y := 0; y < srcH; y++ {
		for x := 0; x < srcW; x++ {
			r, g, b, _ := generated.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
			if r+g+b > 0x18000 {
				continue
			}
			rect := image.Rect(offsetX+x*scaleX, offsetY+y*scaleY, offsetX+(x+1)*scaleX, offsetY+(y+1)*scaleY)
			draw.Draw(canvas, rect, black, image.Point{}, draw.Src)
		}
	}
	return canvas
}

func (a *App) codePreview(w http.ResponseWriter, r *http.Request) {
	var in codePreviewRequest
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	image, e := codePreviewPNG(in.Value, in.Format)
	if e != nil {
		err(w, 400, e.Error())
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(image)
}

func (a *App) scan(w http.ResponseWriter, r *http.Request) {
	var in scanRequest
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	in.Code = strings.TrimSpace(in.Code)
	if in.Code == "" {
		err(w, 400, "Código requerido")
		return
	}
	var id, oldStatus string
	var oldSite sql.NullString
	e := a.Pool.QueryRow(r.Context(), `SELECT id::text,status,site_id::text FROM equipment WHERE code=$1 OR serial=$1`, in.Code).Scan(&id, &oldStatus, &oldSite)
	if e != nil {
		err(w, 404, "Código no encontrado")
		return
	}
	if oldStatus == "RETIRED" {
		err(w, 409, "Equipo dado de baja: no se puede mover")
		return
	}
	// idempotencia: si el evento ya existe, no volver a mover el equipo
	if in.ClientEventID != "" {
		var exists bool
		if e := a.Pool.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM movements WHERE client_event_id=$1)`, in.ClientEventID).Scan(&exists); e == nil && exists {
			write(w, 200, map[string]any{"ok": true, "duplicate": true, "message": "Escaneo ya registrado, no se duplicó"})
			return
		}
	}
	outRadius := false
	if in.Lat != nil && in.Lng != nil && in.SiteID != "" {
		var slat, slng sql.NullFloat64
		var radius int
		if e := a.Pool.QueryRow(r.Context(), `SELECT lat,lng,radius_m FROM sites WHERE id=$1`, in.SiteID).Scan(&slat, &slng, &radius); e == nil && slat.Valid && slng.Valid {
			if DistanceM(*in.Lat, *in.Lng, slat.Float64, slng.Float64) > float64(radius) {
				outRadius = true
			}
		}
	}
	ct, e := a.Pool.Exec(r.Context(), `INSERT INTO movements(equipment_id,user_id,type,from_site_id,to_site_id,from_status,to_status,lat,lng,out_of_radius,client_event_id,notes) VALUES($1,$2,'SCAN',$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(client_event_id) DO NOTHING`, id, user(r).ID, nullUUID(oldSite.String), nullUUID(in.SiteID), oldStatus, strOr(in.Status, oldStatus), in.Lat, in.Lng, outRadius, nullStr(in.ClientEventID), in.Notes)
	if e != nil {
		err(w, 400, "No se pudo registrar escaneo")
		return
	}
	if ct.RowsAffected() == 0 {
		write(w, 200, map[string]any{"ok": true, "duplicate": true, "message": "Escaneo ya registrado, no se duplicó"})
		return
	}
	status := strOr(in.Status, oldStatus)
	allowed := map[string]bool{"IN_WAREHOUSE": true, "INSTALLED": true, "IN_REPAIR": true, "RETIRED": true}
	if !allowed[status] {
		err(w, 400, "Estado inválido")
		return
	}
	if _, e := a.Pool.Exec(r.Context(), `UPDATE equipment SET status=$2,site_id=coalesce($3,site_id),sublocation_id=coalesce($4,sublocation_id),updated_at=now() WHERE id=$1`, id, status, nullUUID(in.SiteID), nullUUID(in.SublocationID)); e != nil {
		err(w, 500, "No se pudo actualizar equipo")
		return
	}
	a.audit(r, user(r), "escaneo", in.Code)
	write(w, 200, map[string]any{"ok": true, "out_of_radius": outRadius})
}
func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}
func SLADue(sev string, now time.Time) time.Time {
	h := map[string]int{"CRITICA": 4, "ALTA": 8, "MEDIA": 24, "BAJA": 72}[strings.ToUpper(sev)]
	if h == 0 {
		h = 24
	}
	return now.Add(time.Duration(h) * time.Hour)
}
func (a *App) closeIncident(w http.ResponseWriter, r *http.Request) {
	var in struct{ Destination string }
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	if !map[string]bool{"TALLER": true, "REPARADO": true, "BAJA": true}[in.Destination] {
		err(w, 400, "Cerrar exige destino: TALLER, REPARADO o BAJA")
		return
	}
	var eq sql.NullString
	e := a.Pool.QueryRow(r.Context(), `UPDATE incidents SET status='CLOSED',destination=$2,closed_at=now() WHERE id=$1 RETURNING equipment_id::text`, r.PathValue("id"), in.Destination).Scan(&eq)
	if e != nil {
		err(w, 404, "Incidencia no encontrada")
		return
	}
	if eq.Valid {
		st := map[string]string{"TALLER": "IN_REPAIR", "REPARADO": "IN_WAREHOUSE", "BAJA": "RETIRED"}[in.Destination]
		a.Pool.Exec(r.Context(), `UPDATE equipment SET status=$2 WHERE id=$1`, eq.String, st)
	}
	a.audit(r, user(r), "incidencia_cerrada", in.Destination)
	write(w, 200, map[string]any{"ok": true})
}
func (a *App) createCount(w http.ResponseWriter, r *http.Request) {
	var in struct{ SiteID, Mode string }
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	if in.SiteID == "" {
		err(w, 400, "Selecciona una sede")
		return
	}
	var id string
	e := a.Pool.QueryRow(r.Context(), `INSERT INTO count_sessions(site_id,mode,created_by) VALUES($1,$2,$3) RETURNING id::text`, in.SiteID, strOr(in.Mode, "MANUAL"), user(r).ID).Scan(&id)
	if e != nil {
		err(w, 400, "No se pudo crear conteo")
		return
	}
	// líneas esperadas por equipo de la sede (conteo ciego: front no muestra esperado al contar)
	a.Pool.Exec(r.Context(), `INSERT INTO count_lines(session_id,product_id,equipment_id,sublocation_id,expected,counted) SELECT $1,product_id,id,sublocation_id,1,0 FROM equipment WHERE site_id=$2 AND status<>'RETIRED' ON CONFLICT DO NOTHING`, id, in.SiteID)
	write(w, 201, map[string]any{"id": id})
}
func (a *App) listCounts(w http.ResponseWriter, r *http.Request) {
	out, e := rows(r.Context(), a, `SELECT c.*,si.name site_name,(SELECT count(*) FROM count_lines l WHERE l.session_id=c.id) lines,(SELECT count(*) FROM count_lines l WHERE l.session_id=c.id AND l.counted<>l.expected) differences FROM count_sessions c LEFT JOIN sites si ON si.id=c.site_id ORDER BY c.created_at DESC LIMIT 100`)
	if e != nil {
		err(w, 500, "No se pudo consultar conteos")
		return
	}
	write(w, 200, out)
}
func (a *App) countLine(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code, EquipmentID, SublocationID string
		Counted                          *int
	}
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	eq := in.EquipmentID
	if eq == "" && in.Code != "" {
		a.Pool.QueryRow(r.Context(), `SELECT id::text FROM equipment WHERE code=$1 OR serial=$1`, strings.TrimSpace(in.Code)).Scan(&eq)
	}
	if eq == "" {
		err(w, 404, "Equipo no encontrado")
		return
	}
	counted := 1
	if in.Counted != nil {
		counted = *in.Counted
	}
	// Si el equipo no estaba en la sesión (inesperado), expected=0 para marcar diferencia.
	_, e := a.Pool.Exec(r.Context(), `INSERT INTO count_lines(session_id,equipment_id,sublocation_id,expected,counted) VALUES($1,$2,$3,0,$4) ON CONFLICT(session_id,equipment_id) DO UPDATE SET counted=EXCLUDED.counted`, r.PathValue("id"), eq, nullUUID(in.SublocationID), counted)
	if e != nil {
		err(w, 400, "No se pudo registrar línea")
		return
	}
	write(w, 200, map[string]any{"ok": true, "blind": true})
}
func CountHasDifferences(expected, counted []int) bool {
	for i := range expected {
		if i >= len(counted) || expected[i] != counted[i] {
			return true
		}
	}
	return len(expected) != len(counted)
}
func (a *App) closeCount(w http.ResponseWriter, r *http.Request) {
	var diffs int
	if e := a.Pool.QueryRow(r.Context(), `SELECT count(*) FROM count_lines WHERE session_id=$1 AND counted<>expected`, r.PathValue("id")).Scan(&diffs); e != nil {
		err(w, 404, "Conteo no encontrado")
		return
	}
	if diffs > 0 && user(r).Role != "ADMIN" {
		err(w, 403, "Hay diferencias: solo ADMIN puede cerrar")
		return
	}
	ct, e := a.Pool.Exec(r.Context(), `UPDATE count_sessions SET status='CLOSED',closed_by=$2,closed_at=now() WHERE id=$1 AND status='OPEN'`, r.PathValue("id"), user(r).ID)
	if e != nil || ct.RowsAffected() == 0 {
		err(w, 404, "Conteo no encontrado o ya cerrado")
		return
	}
	a.audit(r, user(r), "conteo_cerrado", fmt.Sprintf("diferencias=%d", diffs))
	write(w, 200, map[string]any{"ok": true, "differences": diffs})
}
func ParseCSV(data []byte) ([][]string, error) {
	return csv.NewReader(strings.NewReader(string(data))).ReadAll()
}
func (a *App) importCSV(w http.ResponseWriter, r *http.Request) {
	if user(r).Role == "LECTURA" {
		err(w, 403, "Tu rol es solo lectura")
		return
	}
	confirm := r.URL.Query().Get("confirm") == "true"
	f, _, e := r.FormFile("file")
	if e != nil {
		err(w, 400, "Sube un archivo CSV")
		return
	}
	defer f.Close()
	b, _ := io.ReadAll(io.LimitReader(f, 5<<20))
	recs, e := ParseCSV(b)
	if e != nil || len(recs) < 2 {
		err(w, 400, "CSV inválido o vacío")
		return
	}
	head := map[string]int{}
	for i, h := range recs[0] {
		head[strings.ToLower(strings.TrimSpace(h))] = i
	}
	get := func(rec []string, k string) string {
		if i, ok := head[k]; ok && i < len(rec) {
			return strings.TrimSpace(rec[i])
		}
		return ""
	}
	errs, ok := []string{}, 0
	seen := map[string]int{}
	for ln, rec := range recs[1:] {
		code, sku, site, subName := get(rec, "codigo"), get(rec, "modelo_sku"), get(rec, "sede"), get(rec, "sububicacion")
		var pid, sid, sub sql.NullString
		a.Pool.QueryRow(r.Context(), `SELECT id::text FROM products WHERE lower(sku)=lower($1)`, sku).Scan(&pid)
		a.Pool.QueryRow(r.Context(), `SELECT id::text FROM sites WHERE lower(name)=lower($1)`, site).Scan(&sid)
		if sid.Valid {
			a.Pool.QueryRow(r.Context(), `SELECT id::text FROM sublocations WHERE lower(name)=lower($1) AND site_id=$2`, subName, sid.String).Scan(&sub)
		}
		if code == "" || !pid.Valid || !sid.Valid || !sub.Valid {
			errs = append(errs, fmt.Sprintf("Línea %d: falta código o modelo/sede/sububicación no existe en la sede (no se inventa)", ln+2))
			continue
		}
		estado := strOr(get(rec, "estado"), "IN_WAREHOUSE")
		cc, cn, ce := a.resolveClient(r.Context(), get(rec, "codigo_cliente"), estado)
		if ce != nil {
			errs = append(errs, fmt.Sprintf("Línea %d: %s", ln+2, ce))
			continue
		}
		if !validEquipmentStatus(estado) {
			errs = append(errs, fmt.Sprintf("Línea %d: estado inválido", ln+2))
			continue
		}
		rc, rn, re := a.resolveResponsible(r.Context(), get(rec, "codigo_responsable"))
		if re != nil {
			errs = append(errs, fmt.Sprintf("Línea %d: %s", ln+2, re))
			continue
		}
		serial := get(rec, "serie")
		dupMsg, dupErr := a.checkEquipmentDuplicate(r.Context(), code, serial, "")
		if dupErr != nil {
			errs = append(errs, fmt.Sprintf("Línea %d: no se pudo verificar duplicado", ln+2))
			continue
		}
		if dupMsg != "" {
			errs = append(errs, fmt.Sprintf("Línea %d: %s", ln+2, dupMsg))
			continue
		}
		seenDuplicate := false
		for _, key := range []string{normalizeEquipmentCode(code), normalizeEquipmentCode(serial)} {
			if key == "" {
				continue
			}
			if first, exists := seen[key]; exists {
				errs = append(errs, fmt.Sprintf("Línea %d: código o serie repetido en el CSV, ya viene en la línea %d", ln+2, first))
				seenDuplicate = true
				break
			}
		}
		if seenDuplicate {
			continue
		}
		for _, key := range []string{normalizeEquipmentCode(code), normalizeEquipmentCode(serial)} {
			if key != "" {
				seen[key] = ln + 2
			}
		}
		if !confirm {
			ok++
			continue
		}
		val, _ := strconv.ParseFloat(strings.ReplaceAll(get(rec, "valor_libro"), ",", ""), 64)
		_, e := a.Pool.Exec(r.Context(), `INSERT INTO equipment(code,serial,product_id,site_id,sublocation_id,status,responsible_code,responsible,client_name,client_code,book_value_cents) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, code, serial, pid.String, sid.String, sub.String, estado, nullStr(rc), rn, cn, cc, int64(val*100))
		if e != nil {
			errs = append(errs, fmt.Sprintf("Línea %d: código o serie duplicado, o dato inválido", ln+2))
		} else {
			ok++
		}
	}
	a.audit(r, user(r), "importacion_csv", fmt.Sprintf("confirm=%v ok=%d errores=%d", confirm, ok, len(errs)))
	write(w, 200, map[string]any{"confirm": confirm, "ok": ok, "errors": errs})
}
func (a *App) exportCSV(w http.ResponseWriter, r *http.Request) {
	out, _ := rows(r.Context(), a, `SELECT e.code,coalesce(e.serial,'') serial,coalesce(p.sku,'') sku,coalesce(si.name,'') sede,coalesce(sub.name,'') sububicacion,e.status,coalesce(e.responsible_code,'') responsible_code,coalesce(e.responsible,'') responsible,coalesce(e.client_name,'') client_name,coalesce(e.client_code,'') client_code,e.book_value_cents FROM equipment e LEFT JOIN products p ON p.id=e.product_id LEFT JOIN sites si ON si.id=e.site_id LEFT JOIN sublocations sub ON sub.id=e.sublocation_id ORDER BY e.code`)
	w.Header().Set("Content-Type", "text/csv")
	cw := csv.NewWriter(w)
	cw.Write([]string{"codigo", "serie", "modelo_sku", "sede", "sububicacion", "estado", "codigo_responsable", "responsable", "cliente", "codigo_cliente", "valor_libro_centavos"})
	keys := []string{"code", "serial", "sku", "sede", "sububicacion", "status", "responsible_code", "responsible", "client_name", "client_code", "book_value_cents"}
	for _, m := range out {
		rec := []string{}
		for _, k := range keys {
			rec = append(rec, fmt.Sprint(m[k]))
		}
		cw.Write(rec)
	}
	cw.Flush()
}
func NewTOTPSecret() string {
	b := make([]byte, 20)
	rand.Read(b)
	return base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b)
}
func TOTPCode(secret string, t time.Time) string {
	key, e := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(secret))
	if e != nil {
		return ""
	}
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(t.Unix()/30))
	m := hmac.New(sha1.New, key)
	m.Write(buf[:])
	s := m.Sum(nil)
	o := s[len(s)-1] & 0xf
	v := (binary.BigEndian.Uint32(s[o:o+4]) & 0x7fffffff) % 1000000
	return fmt.Sprintf("%06d", v)
}
func ValidTOTP(secret, code string, t time.Time) bool {
	if secret == "" || code == "" {
		return false
	}
	for _, d := range []time.Duration{-30 * time.Second, 0, 30 * time.Second} {
		if hmac.Equal([]byte(TOTPCode(secret, t.Add(d))), []byte(code)) {
			return true
		}
	}
	return false
}
func (a *App) mfaEnroll(w http.ResponseWriter, r *http.Request) {
	secret := NewTOTPSecret()
	if _, e := a.Pool.Exec(r.Context(), `UPDATE users SET mfa_secret=$2,mfa_enabled=false WHERE id=$1`, user(r).ID, secret); e != nil {
		err(w, 500, "No se pudo generar MFA")
		return
	}
	write(w, 200, map[string]any{"secret": secret, "message": "Guárdalo en tu app autenticadora y verifica un código para activar"})
}
func (a *App) mfaVerify(w http.ResponseWriter, r *http.Request) {
	var in struct{ Code string }
	if e := body(r, &in); e != nil {
		err(w, 400, "JSON inválido")
		return
	}
	var secret sql.NullString
	if e := a.Pool.QueryRow(r.Context(), `SELECT mfa_secret FROM users WHERE id=$1`, user(r).ID).Scan(&secret); e != nil {
		err(w, 404, "Usuario no encontrado")
		return
	}
	if !ValidTOTP(secret.String, in.Code, time.Now()) {
		err(w, 400, "Código incorrecto")
		return
	}
	if _, e := a.Pool.Exec(r.Context(), `UPDATE users SET mfa_enabled=true WHERE id=$1`, user(r).ID); e != nil {
		err(w, 500, "No se pudo activar MFA")
		return
	}
	write(w, 200, map[string]any{"ok": true})
}
func SortedKeys(m map[string]any) []string {
	ks := []string{}
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}
