# Notas para Android

App Android que abre o Notas publicado (https://airtonfa.github.io/notas-tab/) por dentro, em tela cheia fixa.
O Notas continua o mesmo: cada melhoria publicada no site aparece no app sozinha.

## Por que um app

No Chrome, quando o braço encosta na borda de baixo, a barra do Android sobe e a janela do Chrome encolhe, e a folha pula.
Uma página da web não consegue esconder essa barra. O app consegue:

- **Tela cheia fixa:** as barras do Android ficam escondidas. Se alguém puxar pela borda, elas aparecem *por cima* da folha e somem sozinhas; a folha não muda de tamanho.
- **Borda de baixo:** os 200 dp de baixo das bordas laterais ficam fora do gesto de Voltar (é o máximo que o Android permite).
- **Tela sempre ligada** enquanto o app está aberto.
- **Zoom do navegador desligado** (o zoom da própria folha continua com o cadeado do Notas).

## O que muda para quem usa

- **As notas ficam guardadas no app**, separadas das notas do Chrome. Para levar as notas: no Notas do Chrome, Backup › Salvar backup completo; no app, Backup › Importar arquivo de backup.
- **Compartilhar e Baixar** (backup, PDF anotado) passam pelo Android. "Baixar" grava na pasta Downloads.
- **Google Drive:** o Google não deixa fazer login dentro de um app que mostra páginas. Por isso o app faz o login pelo próprio Android
  (conta do aparelho) e entrega o acesso ao Notas do mesmo jeito que o Google entregaria. Para isso o projeto "Notas" no Google Cloud
  precisa de um cliente OAuth do tipo **Android**, com o pacote `io.github.airtonfa.notas` e a impressão SHA-1 da chave que assina o APK.
  Sem ele, "Conectar ao Google Drive" mostra o erro `app_android_nao_registrado`.

## Como o APK é montado

O GitHub monta o APK (Actions › "App Android do Notas") a cada mudança na pasta `android/`. O arquivo fica em *Artifacts* da execução.

Assinatura: os segredos do repositório `NOTAS_KEYSTORE_B64` (chave PKCS12 em base64, apelido `notas`) e `NOTAS_KEYSTORE_PASS`.
Sem eles o APK sai com uma chave temporária, que muda a cada montagem: serve para testar, mas cada versão nova só instala
depois de desinstalar a anterior (e desinstalar apaga as notas guardadas no app).

## Instalar no tablet

1. Baixe o APK no tablet.
2. Toque no arquivo. Na primeira vez o Android pede para permitir instalar apps desta fonte (Chrome ou Meus Arquivos): permita.
3. Toque em Instalar. O ícone "Notas" aparece na tela de apps.

## Código

- `app/src/main/java/io/github/airtonfa/notas/MainActivity.kt`: tela cheia, borda, login do Google, arquivos.
- `app/src/main/assets/ponte.js`: roda antes da página do Notas (só em airtonfa.github.io) e liga a página ao Android.
