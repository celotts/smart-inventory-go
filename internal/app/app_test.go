package app

import (
	"bytes"
	"image/png"
	"net/http/httptest"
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
		format string
		width  int
		height int
	}{
		{format: "qr", width: 320, height: 320},
		{format: "code128", width: 640, height: 320},
	} {
		data, err := codePreviewPNG("EQ-001", tc.format)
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
	}
}

func TestCodePreviewPNGRejectsUnsupportedFormat(t *testing.T) {
	if _, err := codePreviewPNG("EQ-001", "unknown"); err == nil {
		t.Fatal("expected unsupported format error")
	}
}
