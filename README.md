# Smart Inventory Go

Versión Go de Smart-Inventory, creada aparte sin tocar la versión Python en `~/develop/python/smart-inventory`.

## Levantar

```bash
cd ~/develop/go/smart-inventory
make up
```

Abrir http://localhost:8082

Demo local: `admin@demo.local` / `Demo1234!` y `operador@demo.local` / `Demo1234!`. Cambiar antes de cualquier cliente y apagar `SEED_DEMO`.

## Matriz de paridad Python vs Go

| Función | Python | Go primera entrega |
|---|---|---|
| Login, roles, usuarios | Sí | Sí |
| MFA TOTP | Sí | Sí, enrolar y verificar; obligatorio por rol pendiente |
| Sedes y sububicaciones | Sí | Sí |
| Modelos/productos, mínimo, valor libro | Sí | Sí |
| Equipos instalados/almacén/taller/baja | Sí | Sí |
| Escáner QR/barras cámara + manual | Sí, con ZXing respaldo | Cámara con BarcodeDetector + manual; ZXing local pendiente |
| Cola offline de escaneos | Sí | Sí, sincroniza al reconectar, idempotente por evento |
| Geo-validación fuera de radio | Sí | Sí, marca fuera de radio |
| Conteo manual y por escaneo ciego | Sí | Sí; aprobación de diferencias solo ADMIN |
| Service Desk SLA, taller/reparado/baja | Sí | Sí, cierre exige destino |
| Existencias por sede/sububicación y valor libro | Sí | Sí |
| Movimientos y auditoría inmutable | Sí | Sí, cadena hash + trigger anti UPDATE/DELETE |
| Importación CSV con validación y errores por fila | Sí | Sí |
| Exportación CSV y plantilla | Sí | Sí |
| Duplicados por serie | Sí | Endpoint sí; pantalla dedicada pendiente |
| IA preguntas/clasificación | Sí, Ollama/OpenAI | Interfaz apagada por defecto; motor IA pendiente |
| Correo/alertas, compras, foto/firma, portal, multi-empresa, push, cobro | Parcial/no | No en esta entrega |
| Prueba cámara iPhone HTTPS | Pendiente en Python | Pendiente igual: cámara exige HTTPS o localhost |

## Git

Repo local inicializado si se copió con `.git`. GitHub no se crea sin confirmar público o privado:

```bash
cd ~/develop/go/smart-inventory
gh repo create smart-inventory-go --private --source=. --remote=origin --push
```

Cambiar `--private` por `--public` solo si Carlos lo decide.

## Seguridad

Tenant no aplica: es mono-empresa como el Python actual, una instalación por empresa. JWT firmado, bcrypt, auditoría inmutable, roles. Antes de cliente: cambiar secretos demo, HTTPS con dominio, respaldo externo con restauración probada y MFA obligatorio tras enrolar.
