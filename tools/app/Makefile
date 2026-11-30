COMPOSE ?= ../../local/deployment-service/docker-compose.yml
APP_DIR := browser-app

.PHONY: all redeploy frontend app dm status

all: redeploy

redeploy: frontend app dm status

app: frontend
	docker compose -f $(COMPOSE) up -d --build --remove-orphans app

dm: app
	docker compose -f $(COMPOSE) up -d --no-deps --force-recreate dm-service

frontend:
	npm --prefix $(APP_DIR) run build
	@if systemctl --user is-active --quiet aibrand-browser-dev.service; then \
		systemctl --user restart aibrand-browser-dev.service; \
	fi

status:
	docker compose -f $(COMPOSE) ps
	@curl -sf http://127.0.0.1:8765/api/health >/dev/null && echo "app (web+api :8765): ok" || echo "app (web+api :8765): down"
	@curl -sf http://127.0.0.1:8100/ >/dev/null && echo "vite-dev (:8100): ok" || echo "vite-dev (:8100): down"
