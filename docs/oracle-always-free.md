# Oracle Cloud Always Free — Vision Craft Worker

Este guia prepara o worker para uma VM OCI Ampere A1 (ARM64), sem criar recursos na Oracle e sem alterar a conta/billing.

## Arquitetura

- Aplicação web/API: permanece separada (Render/Supabase conforme configuração do projeto).
- Dados e autenticação: Supabase.
- Worker: VM.Standard.A1.Flex na região home da tenancy.
- Processamento: Docker + FFmpeg; a imagem é compilada na própria VM ARM64.
- Dados persistentes: `/var/lib/vision-craft-worker` (jobs e vídeos gerados).
- Temporários: `/var/tmp/vision-craft-worker`.
- Porta interna: `127.0.0.1:10000`; não fica exposta diretamente à internet.

## Limites Always Free e seleção segura

Na região home, o limite Ampere A1 Always Free é de até 2 OCPUs e 12 GB de RAM no total. Para o worker, a configuração-alvo é uma única VM com 2 OCPUs e 12 GB, se a Console mostrar a forma como **Always Free-eligible**.

O armazenamento em bloco Always Free é de 200 GB no total, somando volumes de boot e volumes anexados. A imagem da instância cria um volume de boot que consome parte desse limite. Não crie discos, IPs, balanceadores ou outros recursos sem conferir a indicação Always Free-eligible e o custo estimado.

A disponibilidade de Ampere A1 pode variar. Se aparecer `Out of host capacity`, aguarde e tente novamente mais tarde. Só tente outro Availability Domain se a região home realmente oferecer outro domínio; São Paulo (Brazil East) apresenta apenas AD-1, então não há um segundo domínio nessa região para alternar. Não mude a região home nem faça upgrade para contornar a falta de capacidade.

A Oracle pode recuperar instâncias Always Free consideradas ociosas segundo os critérios publicados para um período de sete dias. Portanto, Always Free não é uma garantia de SLA.

## Pré-requisitos na Console OCI

Quando a conta estiver pronta:

1. Confirme que o tipo de conta permanece Free Tier/Always Free; não clique em Upgrade.
2. Na região home, crie uma VM com imagem Ubuntu Linux ARM64/AArch64 elegível para Always Free.
3. Selecione `VM.Standard.A1.Flex`, com 2 OCPUs e 12 GB de memória (ou reduza somente se a Console não permitir).
4. Use o volume de boot padrão elegível e confirme o custo estimado antes de criar.
5. Associe uma chave SSH pública criada no seu computador. Nunca compartilhe a chave privada.
6. Crie/associe uma VCN e subnet pública com IP público, mas não abra a porta 10000.
7. No Security List/NSG, mantenha SSH restrito ao seu IP e não adicione regra pública para a porta 10000. As portas 80/443 só serão necessárias depois de definir HTTPS.

## Bootstrap do worker

O repositório é público e o script pode clonar diretamente o branch escolhido. Após a VM Ubuntu ARM64 estar acessível por SSH:

```bash
git clone https://github.com/tici00/vision-craft-worker.git
cd vision-craft-worker
bash scripts/oracle-setup.sh
```

O script:
- instala Docker Engine a partir dos pacotes Ubuntu;
- clona/atualiza o worker;
- compila a imagem Docker nativamente na arquitetura ARM64 da VM;
- pede um `VIDEO_WORKER_TOKEN` forte (mínimo 32 caracteres);
- grava o token em `/etc/vision-craft-worker.env` com permissão 600;
- cria um serviço systemd com reinício automático;
- monta jobs/resultados em `/var/lib/vision-craft-worker`;
- mantém a porta do worker ligada apenas a `127.0.0.1:10000`.

Não coloque tokens em comandos, histórico do shell, GitHub ou neste repositório.

## Verificação

Na VM:

```bash
sudo systemctl status vision-craft-worker
curl http://127.0.0.1:10000/health
sudo journalctl -u vision-craft-worker -n 100 --no-pager
```

A resposta de health deve indicar `ok: true`, versão do FFmpeg e `persistence.enabled: true`.

## HTTPS e integração — etapa posterior

A API principal chama o worker por HTTPS. Não conecte a aplicação a uma URL HTTP pública nem exponha a porta 10000 diretamente.

Depois de escolher um domínio/subdomínio e apontá-lo para o IP público da VM, instalaremos Caddy/Let's Encrypt como proxy reverso em 80/443 para `127.0.0.1:10000`. Só então abriremos 80/443 no NSG/Security List e configuraremos `VIDEO_WORKER_URL` e `VIDEO_WORKER_TOKEN` nos segredos da aplicação. O token será o mesmo valor criado durante o bootstrap, inserido diretamente nos painéis de configuração.

Se ainda não houver domínio, pare após validar o health local. Não exponha o serviço em HTTP.

## Atualização

Depois de integrar uma nova versão no branch principal:

```bash
cd /opt/vision-craft-worker
git pull --ff-only
sudo docker build --pull -t vision-craft-worker:oracle .
sudo systemctl restart vision-craft-worker
sudo systemctl status vision-craft-worker
```

## Custos e limites

Este procedimento não cria recursos OCI. A VM e os volumes devem ser criados manualmente pela usuária, conferindo o rótulo Always Free-eligible e a estimativa de custo na tela final. Não faça upgrade de conta nem crie recursos pagos para resolver indisponibilidade. O worker não usa serviços de IA pagos.
