# Agente PvP Top 500 — Instruções Compartilhadas (Multi-Modelo)

Este repositório contém o `pokeidle-hub` com um agente de otimização de posicionamento PvP que **mantém memória compartilhada entre modelos** (Motor Local 0-token, Ollama, Claude, Codex e Gemini).

## Regras de Economia de Tokens e Memória
1. **Leia sempre primeiro `pokeidle-hub/data/pvp-agent/playbook.md`** (~1 KB) antes de abrir arquivos grandes. Só consulte `pokeidle-hub/data/pvp-agent/memory.json` se precisar de números detalhados de partidas/formações.
2. **Fonte de dados Top 200 (0 tokens de LLM):** `https://iampiscis.github.io/pokepocketferramentas/posicionamento/posicionamento.json` (cache local em `pokeidle-hub/data/pvp-agent/top200-cache.json`).
3. **Trava de Segurança:** Nunca altere os 5 Pokémon escalados no time PvP (`pokemonIds`). Apenas otimize as **casas (`0..29`)** sem duplicatas:
   - `F0 (Frente)`: `0..5`
   - `F1 (Meio-Frente)`: `6..13`
   - `F2 (Meio)`: `14..21`
   - `F3 (Fundo)`: `22..25`
   - `F4 (Recuado)`: `26..29`
4. **Persistência ao trocar de modelo:** Sempre registre novas descobertas curtas em `learnings` (via `memory.json` ou colando o JSON `{"casas":[...],"regra":"...","motivo":"..."}` na aba **PvP IA** do `pokeidle-hub`) e nunca grave API keys fora do `userData` do Electron.
