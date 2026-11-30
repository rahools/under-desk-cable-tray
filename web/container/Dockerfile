# Build from the repo root:  docker build -f web/container/Dockerfile -t tray-gen .
FROM python:3.12-slim

# OCP (OpenCascade) needs OpenGL + glib at import time
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt /tmp/req-cad.txt
COPY web/container/requirements.txt /tmp/req-web.txt
RUN pip install --no-cache-dir -r /tmp/req-cad.txt -r /tmp/req-web.txt

COPY tray.py /app/tray.py
COPY web/container/app.py /app/app.py

# Warm the bytecode cache so the first request doesn't also pay for the imports
RUN python -c "import build123d, bd_warehouse.thread, app" && useradd -m app && chown -R app /app
USER app

EXPOSE 8080
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8080"]
