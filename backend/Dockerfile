FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY . .
RUN useradd --uid 1000 --create-home app && mkdir -p /data/media && chown -R app /data /app
USER app
ENV MEDIA_ROOT=/data/media
EXPOSE 8000
# migrations and the demo run once per start; both are idempotent
CMD ["sh", "-c", "python manage.py migrate --noinput && python manage.py createcachetable && python manage.py load_demo && gunicorn config.wsgi -b 0.0.0.0:8000 -w 3 --timeout 120 --access-logfile -"]
