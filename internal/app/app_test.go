package app

import (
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
