COMPOSE ?= ../../local/deployment-service/docker-compose.yml
APP_DIR := browser-app

.PHONY: all redeploy frontend backend dm status

all: redeploy

redeploy: backend dm frontend status

backend:
	docker compose -f $(COMPOSE) up -d --build backend

dm: backend
	docker compose -f $(COMPOSE) up -d --no-deps --force-recreate dm-service

frontend:
	npm --prefix $(APP_DIR) run build
	@if systemctl --user is-active --quiet aibrand-browser-dev.service; then \
		systemctl --user restart aibrand-browser-dev.service; \
	fi

status:
	docker compose -f $(COMPOSE) ps
	@curl -sf http://127.0.0.1:8765/api/health >/dev/null && echo "backend: ok" || echo "backend: down"
	@curl -sf http://127.0.0.1:8100/ >/dev/null && echo "frontend: ok" || echo "frontend: down"
