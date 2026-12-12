# AI News Digest

## Деплой на VDS

Запускай из корня проекта на Mac. На VDS нужны Docker Compose и заполненный `~/ai-news-digest/.env.deploy`. [Настройки окружения и HTTPS](docs/deploy.md).

```sh
# Собрать образы для архитектуры VDS
DOCKER_DEFAULT_PLATFORM=linux/amd64 docker compose --env-file .env.deploy build api web
# Подготовить каталог на сервере и скопировать Compose
ssh ubuntu@82.47.160.188 'mkdir -p ~/ai-news-digest'
scp compose.yaml ubuntu@82.47.160.188:ai-news-digest/
# Передать сжатые образы по SSH и загрузить их в Docker
docker image save --platform linux/amd64 ai-news-digest-backend:local ai-news-digest-web:latest \
  | gzip -1 | ssh ubuntu@82.47.160.188 'gzip -dc | sudo docker load'
# Запустить контейнеры из готовых образов и дождаться готовности
ssh ubuntu@82.47.160.188 \
  'cd ~/ai-news-digest && sudo docker compose --env-file .env.deploy up -d --no-build --wait'
# Проверить публичный API по HTTPS
curl -fsS https://ai-digest-5844.duckdns.org/api/
```
