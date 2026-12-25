package main

import (
	"context"
	"log"
	"net/http"
	"os"
	_ "time/tzdata"

	"github.com/jackc/pgx/v5/pgxpool"
	"smart-inventory-go/internal/app"
	"smart-inventory-go/web"
)

func main() {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		url = "postgres://smart:smart@postgres:5432/smart_inventory_go?sslmode=disable"
	}
	pool, e := pgxpool.New(context.Background(), url)
	if e != nil {
		log.Fatal(e)
	}
	a := app.New(pool)
	if e := a.MigrateSeed(context.Background()); e != nil {
		log.Fatal(e)
	}
	mux := http.NewServeMux()
	a.Routes(mux)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		http.FileServer(http.FS(web.Files)).ServeHTTP(w, r)
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8082"
	}
	log.Println("Smart Inventory Go en :" + port)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
