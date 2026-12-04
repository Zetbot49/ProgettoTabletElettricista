# Tablet Elettricista — prototipo offline-first

Prototipo didattico per emettere preventivi da tablet in cantiere, anche senza rete.

## Avvio
1. Apri `index.html` nel browser (nessun server richiesto).
2. Compila i campi e premi **Genera Preventivo** → stato SUCCESS (HTTP 201, totale 1.939,80 €).
3. Attiva **Simula Assenza Rete (Piano −2)** e reinvia → stato OFFLINE_BUFFER + salvataggio in `localStorage`.
4. Apri la console e lancia `runTests()` → 13 asserzioni su happy path, validazione 400 e offline.

## Backend reale
In `app.js` imposta `HAS_BACKEND = true` quando `POST /api/v1/preventivi` è disponibile.
Il client HTTP (`creaApiClient`) ha timeout 8 s e lancia `ConnectionError` sui guasti di rete.

## SQL
`schema.sql` è compatibile SQLite: `sqlite3 :memory: ".read schema.sql"` (DDL, 3 INSERT, Query A/B).
Test dei vincoli: decommenta gli INSERT finali, devono fallire.

## Debug
- Errori di rete → il preventivo finisce nel buffer locale, mai schermata bianca.
- `localStorage` non disponibile → fallback automatico a store in memoria.
- Doppio click impedito da `submitBtn.disabled` durante il LOADING.
