-- ==========================================================================
-- schema.sql · Tablet Elettricista
-- Compatibile SQLite (produzione e database fake in-memory :memory:)
-- Esecuzione:  sqlite3 preventivi.db < schema.sql
--              sqlite3 :memory: ".read schema.sql" ".tables"
-- ==========================================================================

PRAGMA foreign_keys = ON;

-- --------------------------------------------------------------------------
-- DDL
-- --------------------------------------------------------------------------
DROP TABLE IF EXISTS preventivi;

CREATE TABLE preventivi (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente           TEXT    NOT NULL CHECK (length(trim(cliente)) > 0),
  ore               INTEGER NOT NULL CHECK (ore > 0),
  tariffa           REAL    NOT NULL CHECK (tariffa > 0),
  codice_materiale  TEXT    NOT NULL CHECK (length(trim(codice_materiale)) > 0),
  totale_ivato      REAL    NOT NULL CHECK (totale_ivato >= 0),
  stato             TEXT    NOT NULL CHECK (stato IN ('CONFERMATO', 'BUFFER_OFFLINE')),
  creato_il         TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Indice per la Query A (risincronizzazione FIFO del buffer)
CREATE INDEX idx_preventivi_stato_creato ON preventivi (stato, creato_il);

-- --------------------------------------------------------------------------
-- DML · 3 preventivi di esempio (2 CONFERMATO, 1 BUFFER_OFFLINE)
-- --------------------------------------------------------------------------
INSERT INTO preventivi (cliente, ore, tariffa, codice_materiale, totale_ivato, stato, creato_il)
VALUES
  ('Impianti Milano',   4, 35.00, 'QUADRO-IND',        1939.80, 'CONFERMATO',     '2026-11-28 08:15:00'),
  ('Studio Rossi',      2, 40.00, 'CAVO-FG7-3G2.5',     353.80, 'CONFERMATO',     '2026-11-30 14:40:00'),
  ('Cantiere Via Po',   6, 35.00, 'DIFF-PURO-25A',      334.28, 'BUFFER_OFFLINE', '2026-12-04 09:05:00');

-- --------------------------------------------------------------------------
-- Query A · buffer da risincronizzare, dal più vecchio al più recente
-- --------------------------------------------------------------------------
SELECT
  id,
  cliente,
  ore,
  tariffa,
  codice_materiale,
  totale_ivato,
  creato_il
FROM preventivi
WHERE stato = 'BUFFER_OFFLINE'
ORDER BY creato_il ASC, id ASC;

-- --------------------------------------------------------------------------
-- Query B · aggregato per cliente (numero preventivi + somma incassata)
-- --------------------------------------------------------------------------
SELECT
  cliente,
  COUNT(*)                     AS numero_preventivi,
  ROUND(SUM(totale_ivato), 2)  AS somma_totale_ivato
FROM preventivi
GROUP BY cliente
ORDER BY somma_totale_ivato DESC;

-- --------------------------------------------------------------------------
-- Verifica vincoli (da eseguire a mano: ogni INSERT deve fallire)
-- --------------------------------------------------------------------------
-- INSERT INTO preventivi (cliente, ore, tariffa, codice_materiale, totale_ivato, stato)
-- VALUES ('X', 0, 35, 'QUADRO-IND', 100, 'CONFERMATO');          -- ore > 0
-- INSERT INTO preventivi (cliente, ore, tariffa, codice_materiale, totale_ivato, stato)
-- VALUES ('X', 4, -1, 'QUADRO-IND', 100, 'CONFERMATO');          -- tariffa > 0
-- INSERT INTO preventivi (cliente, ore, tariffa, codice_materiale, totale_ivato, stato)
-- VALUES ('X', 4, 35, 'QUADRO-IND', 100, 'PERSO');               -- stato non ammesso
-- INSERT INTO preventivi (cliente, ore, tariffa, codice_materiale, totale_ivato, stato)
-- VALUES (NULL, 4, 35, 'QUADRO-IND', 100, 'CONFERMATO');         -- cliente NOT NULL
