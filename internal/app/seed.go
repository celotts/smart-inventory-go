package app

import (
	"context"
	_ "embed"
	"os"

	"golang.org/x/crypto/bcrypt"
)

//go:embed schema.sql
var Schema string

func (a *App) MigrateSeed(ctx context.Context) error {
	if _, e := a.Pool.Exec(ctx, Schema); e != nil {
		return e
	}
	if os.Getenv("SEED_DEMO") == "false" {
		return nil
	}
	h, _ := bcrypt.GenerateFromPassword([]byte("Demo1234!"), bcrypt.DefaultCost)
	// Demo: asegura acceso aun si el volumen ya existía con otra contraseña/MFA.
	if _, e := a.Pool.Exec(ctx, `INSERT INTO users(email,name,password_hash,role,active,mfa_enabled,mfa_secret) VALUES
		('admin@demo.local','Admin Demo',$1,'ADMIN',true,false,NULL),
		('operador@demo.local','Operador Demo',$1,'OPERADOR',true,false,NULL)
		ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name,password_hash=EXCLUDED.password_hash,role=EXCLUDED.role,active=true,mfa_enabled=false,mfa_secret=NULL`, string(h)); e != nil {
		return e
	}
	var site, sub, prod string
	a.Pool.QueryRow(ctx, `INSERT INTO sites(name,city) VALUES('Matriz','Querétaro') ON CONFLICT DO NOTHING RETURNING id::text`).Scan(&site)
	if site == "" {
		a.Pool.QueryRow(ctx, `SELECT id::text FROM sites WHERE name='Matriz'`).Scan(&site)
	}
	a.Pool.QueryRow(ctx, `INSERT INTO sublocations(site_id,name) VALUES($1,'Almacén') ON CONFLICT(site_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id::text`, site).Scan(&sub)
	a.Pool.QueryRow(ctx, `INSERT INTO products(sku,name,brand,category,min_stock,book_value_cents) VALUES('CAM-01','Cámara domo','Demo','CCTV',2,150000) ON CONFLICT(sku) DO UPDATE SET name=EXCLUDED.name RETURNING id::text`).Scan(&prod)
	a.Pool.Exec(ctx, `INSERT INTO clients(code,name) VALUES('CLI-001','Cliente demo'),('CLI-002','Acme Corporativo') ON CONFLICT(code) DO NOTHING`)
	a.Pool.Exec(ctx, `INSERT INTO responsibles(code,name) VALUES('RESP-001','Juan Pérez'),('RESP-002','Ana López') ON CONFLICT(code) DO NOTHING`)
	for i, st := range []string{"IN_WAREHOUSE", "IN_WAREHOUSE", "INSTALLED", "IN_REPAIR"} {
		a.Pool.Exec(ctx, `INSERT INTO equipment(code,serial,product_id,site_id,sublocation_id,status,client_code,client_name,book_value_cents) VALUES($1,$2,$3,$4,$5,$6,'CLI-001','Cliente demo',150000) ON CONFLICT(code) DO NOTHING`, "EQ-00"+string(rune('1'+i)), "SERIE-00"+string(rune('1'+i)), prod, site, sub, st)
	}
	return nil
}
