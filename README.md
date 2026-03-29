# JagVet.ai

Lokal AI-chatt på svenska i webbläsaren. Modellerna körs med **[Transformers.js](https://huggingface.co/docs/transformers.js)** (Qwen3 **ONNX** på **WebGPU**). Ingen egen server och inga API-nycklar.

## Köra lokalt

Webbappen måste laddas via en **riktig URL** (inte `file://`), så att modul- och CDN-laddning fungerar. Använd en statisk filserver, till exempel:

```bash
npx --yes serve -l 3000
```

Öppna sedan adressen som skrivs ut i terminalen (t.ex. `http://localhost:3000`).

## Arkitektur (kort)

- **Profiler**: Vid första start klassificeras enheten som `low` / `medium` / `high` (WebGPU + minneshint). Du kan överskrida i inställningar.
- **Modeller**: Varje profil mappas till en Hugging Face-modell (`onnx-community/Qwen3-*-ONNX`); se `src/llm/models.js`.
- **Chattar**: Sparas lokalt i **IndexedDB** (`src/chats/store.js`).
- **Verktyg**: Function calling via Qwen3 chat-mall (se agentloopen i `src/agent/`).

## Krav

- Webbläsare med **WebGPU** (t.ex. nyare Chrome eller Edge)
- Tillräckligt RAM/VRAM för vald modell; hög profil laddar den största ONNX-byggnaden och kan OOM på svag hårdvara

## Underhåll: import map

`index.html` innehåller en `importmap` för `onnxruntime-web` och `onnxruntime-common`. Vid uppdatering av `@huggingface/transformers`-versionen i `src/llm/engine.js` ska CDN-URL:erna i import map hållas i linje med paketets beroenden.

## Publicera

Lägg filerna på valfri **statisk host** (GitHub Pages, Netlify, S3, osv.). HTTPS-origin krävs för att WebGPU och modulladdning ska fungera som avsett.
