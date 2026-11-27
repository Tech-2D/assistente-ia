-- Esquema reduzido da cota para a auditoria local.
CREATE TABLE tech2d.config_assistente (
    id integer PRIMARY KEY CHECK (id = 1),
    limite_diario integer NOT NULL CHECK (limite_diario BETWEEN 1 AND 1000),
    versao integer NOT NULL CHECK (versao > 0),
    atualizado_em timestamptz NOT NULL DEFAULT now(),
    atualizado_por text NOT NULL
);

CREATE TABLE tech2d.uso_contas_assistente (
    dia date NOT NULL,
    firebase_uid text NOT NULL CHECK (length(firebase_uid) BETWEEN 1 AND 128),
    mensagens integer NOT NULL CHECK (mensagens > 0),
    PRIMARY KEY (dia, firebase_uid)
);

ALTER TABLE tech2d.reservas_mensagens_ia ADD COLUMN limite_aplicado integer CHECK (limite_aplicado > 0);
