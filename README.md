# Smart Inventory Go

Versión Go de Smart-Inventory, creada aparte sin tocar la versión Python en `~/develop/python/smart-inventory`.

## Levantar con Docker

```bash
cp .env.example .env   # opcional: ajustar secretos y puertos
make up                # docker compose up --build -d
```

Abrir [Smart Inventory](http://localhost:8082). Healthcheck: [http://localhost:8082/health](http://localhost:8082/health).
Postgres expuesto en `localhost:5435` (datos persistentes en el volumen `pgdata`).

Arquitectura: un solo contenedor `api` sirve el frontend (embebido en el binario Go) y el backend en el mismo origen (`http://localhost:8082`), y PostgreSQL corre en su propio contenedor. No hay un contenedor de frontend aparte: separar la pantalla en nginx agregaría CORS/proxy y otro punto de falla sin beneficio para este frente en JavaScript sin build. `make up` levanta ambos contenedores (`api` espera a que `postgres` esté saludable). Si los contenedores están abajo, el navegador puede mostrar la pantalla de login guardada en caché, pero el login avisa «Servicio no disponible, consulte con el administrador.», en vez de mostrar «Failed to fetch».

Comandos: `make ps`, `make logs`, `make down`, `make test`. Para borrar también la base: `docker compose -f deployments/docker-compose.yml down -v`.

Imagen: `docker build -f deployments/Dockerfile.api -t smart-inventory-go .`

Demo local: `admin@demo.local` / `Demo1234!` y `operador@demo.local` / `Demo1234!`. Cambiar antes de cualquier cliente y apagar `SEED_DEMO`.

## Clientes y depósito

Todo equipo exige un `client_code` registrado en **Catálogo → Cliente**; el formulario «Nuevo equipo» solo acepta el código, lo busca en la BD (`GET /api/clients/lookup`) y muestra los datos del cliente. No se permiten nombres libres ni códigos inexistentes.

Para equipos en almacén/taller/baja (sin cliente asignado) existe el cliente interno reservado `CLI-000` · «Depósito interno», precargado por defecto cuando el estado es `IN_WAREHOUSE`. La API rechaza `INSTALLED` con `CLI-000`: para instalar, cambia a un cliente real (también puedes abrir «Buscar cliente»). El modal muestra el depósito marcado como «Depósito».

En **Equipos**, **Nuevo equipo** y **Editar** abren un modal con el formulario; al editar se puede guardar con `PUT /api/equipment/{id}` o cancelar sin que la página se desplace. **Borrar** usa `DELETE /api/equipment/{id}` (solo ADMIN; si el equipo tiene movimientos/historial la BD lo impide y se muestra el aviso). El rol `LECTURA` no ve estas acciones.

Los **Movimientos** se generan automáticamente al pulsar **Registrar escaneo** en **Escanear**; no se crean manualmente desde un formulario.

Al escanear un código o seleccionar un producto, se genera una imagen QR o Code 128 a partir del valor leído o del SKU. Se muestra temporalmente en el formulario y no se almacena como archivo ni en la base de datos.

**Leer código desde foto** procesa localmente JPG, PNG, WebP, AVIF, GIF, BMP, SVG y otros formatos que el navegador pueda decodificar. Convierte HEIC/HEIF a JPEG con [heic-to 1.6.7](https://github.com/hoppergee/heic-to) (libheif 1.23.7; licencia [LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html)) y TIFF a PNG con [UTIF.js 3.1.0](https://github.com/photopea/UTIF.js) (MIT) y [Pako 1.0.11](https://github.com/nodeca/pako) (MIT/Zlib). Los conversores se cargan bajo demanda; el TIFF multipágina usa la primera página y los GIF animados se leen según el fotograma que exponga el navegador. La foto no se envía al servidor. La primera conversión requiere conexión para cargar el conversor correspondiente y el lector.

### Extracción visual (opcional)

`POST /api/codes/extract` analiza imágenes con Ollama cuando `AI_ENABLED=true`. Se guardan los resultados de auditoría, no las imágenes.

## Matriz de paridad Python vs Go

| Función | Python | Go primera entrega |
| --- | --- | --- |
| Login, roles, usuarios | Sí | Sí |
| MFA TOTP | Sí | Sí, enrolar y verificar; obligatorio por rol pendiente |
| Sedes y sububicaciones | Sí | Sí |
| Modelos/productos, mínimo, valor libro | Sí | Sí |
| Equipos instalados/almacén/taller/baja | Sí | Sí |
| Escáner QR/barras cámara + foto + manual | Sí, con ZXing respaldo | Cámara y foto con múltiples formatos + manual |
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
cd ~/develop/go/smart-inventory-go
gh repo create smart-inventory-go --private --source=. --remote=origin --push
```

Cambiar `--private` por `--public` solo si Carlos lo decide.

## Seguridad

Tenant no aplica: es mono-empresa como el Python actual, una instalación por empresa. JWT firmado, bcrypt, auditoría inmutable, roles. Antes de cliente: cambiar secretos demo, HTTPS con dominio, respaldo externo con restauración probada y MFA obligatorio tras enrolar.
