-- Téléphones de l'appli mobile moviPay Mail (notifications push) : id = jeton Expo
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  user_id TEXT GENERATED ALWAYS AS (json_extract(data, '$.userId')) VIRTUAL
);
CREATE INDEX devices_user_id ON devices (user_id);
