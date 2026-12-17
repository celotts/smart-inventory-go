up:
	docker compose -f deployments/docker-compose.yml up --build -d
	@echo "Smart Inventory Go: http://localhost:8082"
down:
	docker compose -f deployments/docker-compose.yml down
logs:
	docker compose -f deployments/docker-compose.yml logs -f api
test:
	go test ./...
