# Vision Craft Worker

Worker independente de processamento de mídia para o projeto Vision Craft.

## Estado atual

O worker mantém os endpoints legados e agora também possui um fluxo assíncrono de renderização por URL.

### Já disponível

- verificação da API e do FFmpeg;
- autenticação por `VIDEO_WORKER_TOKEN`;
- extração de áudio via multipart;
- renderização de cortes via multipart (legado);
- criação de jobs assíncronos por `videoUrl`;
- download do vídeo por streaming para disco temporário;
- um único download do vídeo por job;
- progresso por corte;
- resultado parcial quando apenas parte dos cortes falha;
- retry dos cortes que falharam.

### Ainda não é produção

- persistência opcional dos jobs em arquivos JSON quando `WORKER_DATA_DIR` aponta para um volume persistente;
- armazenamento dos arquivos de saída em `WORKER_DATA_DIR/outputs` quando configurado;
- recuperação automática de jobs interrompidos no startup quando `WORKER_DATA_DIR` está em um volume persistente;
- fila distribuída/concurrency control;
- limpeza programada de resultados;
- transcrição, análise multimodal e seleção inteligente dentro do worker.

## Executar localmente

1. Copie `.env.example` para `.env`.
2. Troque `VIDEO_WORKER_TOKEN` por um token longo e secreto.
3. Execute:

```bash
npm install
npm run dev
```

Validação:

```bash
npm run typecheck
npm run build
```

## Docker

```bash
docker build -t vision-craft-worker .
docker run --rm -p 10000:10000 \
  -e VIDEO_WORKER_TOKEN=SEU_TOKEN_SECRETO \
  vision-craft-worker
```

## Endpoints

### GET /health

Verifica a API e o FFmpeg.

### POST /extract-audio

Header:

```text
x-worker-token: SEU_TOKEN
```

Multipart:

```text
video: arquivo de vídeo
```

### POST /render-jobs

Cria uma renderização assíncrona sem reenviar o arquivo inteiro ao worker.

Header:

```text
x-worker-token: SEU_TOKEN
Content-Type: application/json
```

Body:

```json
{
  "videoUrl": "https://storage.example/video.mp4",
  "clips": [
    {"start": 120, "end": 165, "name": "corte-1"},
    {"start": 420, "end": 470, "name": "corte-2"}
  ]
}
```

A resposta é `202 Accepted` com um `jobId`. O worker baixa o vídeo uma única vez e processa os cortes localmente.

### GET /render-jobs/:id

Consulta o estado do job.

Exemplo de resposta durante o processamento:

```json
{
  "ok": true,
  "job": {
    "id": "...",
    "status": "rendering",
    "progress": 50,
    "completed": 1,
    "failed": 0,
    "total": 2,
    "clips": []
  }
}
```

Estados do job: `queued`, `downloading`, `rendering`, `completed`, `partial` e `failed`.

### POST /render-jobs/:id/retry

Repete somente os cortes que falharam no job.

### POST /render-clips (legado)

Continua disponível para compatibilidade com a integração atual. Recebe o vídeo diretamente via multipart e mantém o comportamento síncrono anterior.

## Análise visual assíncrona

A aplicação também pode criar jobs em `POST /frame-jobs`, consultar `GET /frame-jobs/:id` e recuperar os JPEGs em `GET /frame-jobs/:id/frames`. A criação aceita `requestKey` para reutilizar o mesmo job em reenvios idempotentes. Os jobs visuais exigem `WORKER_DATA_DIR` em armazenamento persistente e são retomados após reinicialização.

Cada job visual baixa a origem uma vez, guarda o arquivo e extrai no máximo 48 frames. A integração atual solicita até 12 frames distribuídos pelo vídeo. O intervalo aceito é de 5 a 3600 segundos.

Limites específicos da análise visual (independentes da renderização):

- `VISION_DOWNLOAD_TIMEOUT_MS`: timeout do download; padrão de 60 minutos.
- `VISION_MAX_REMOTE_VIDEO_MB`: tamanho máximo do vídeo; padrão de 8192 MB.
- `VISION_FFMPEG_TIMEOUT_MS`: timeout da extração de frames; padrão de 60 minutos.
- `VISION_FRAME_JOB_RETENTION_DAYS`: retenção de jobs visuais concluídos/falhos; padrão de 7 dias (configurável de 1 a 90).

Esses valores são limites operacionais, não garantia de que qualquer vídeo será processado: memória, CPU, espaço em disco, velocidade de rede e limites do host também se aplicam.

## Persistência opcional em disco

O worker agora aceita `WORKER_DATA_DIR`. Quando essa variável aponta para um volume persistente montado no host (por exemplo, um Render Persistent Disk montado em `/var/data`), os registros JSON dos jobs são gravados em `WORKER_DATA_DIR/jobs` e os arquivos gerados ficam em `WORKER_DATA_DIR/outputs`. No startup, jobs que estavam em `queued`, `downloading` ou `rendering` são re-enfileirados; cortes já concluídos são mantidos e não são renderizados novamente.

Sem `WORKER_DATA_DIR`, o worker preserva o comportamento anterior: estado e arquivos ficam em armazenamento efêmero. O endpoint `/health` informa `persistence.enabled`, mas isso apenas confirma que o diretório configurado está acessível; o operador ainda precisa garantir que o caminho corresponda a um volume persistente real no provedor de hospedagem.

A URL assinada da origem é persistida junto ao job e pode expirar durante uma reinicialização. Nesse caso, o job falha com erro de download; a aplicação principal deve recriar a URL assinada e reenviar o lote. Os arquivos de saída concluídos permanecem no volume persistente.

O `videoUrl` precisa ser acessível pelo worker. Para produção, a integração deve fornecer uma URL temporária/assinada do armazenamento privado do Vision Craft, e não uma URL pública permanente.
