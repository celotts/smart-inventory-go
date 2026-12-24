COMPOSE = docker compose -f deployments/docker-compose.yml $(if $(wildcard .env),--env-file .env,)

up:
	$(COMPOSE) up --build -d
	@echo "Smart Inventory Go: http://localhost:8082"
down:
	$(COMPOSE) down
logs:
	$(COMPOSE) logs -f api
ps:
	$(COMPOSE) ps
test:
	go test ./...
