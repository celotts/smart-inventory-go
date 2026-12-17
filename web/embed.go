package web

import (
	"embed"
	"io/fs"
)

//go:embed static
var raw embed.FS
var Files, _ = fs.Sub(raw, "static")
