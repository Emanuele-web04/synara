ALTER TABLE product_events ADD COLUMN network TEXT
  CHECK (network IS NULL OR network IN ('wifi', 'cellular', 'wired', 'other', 'none'));
ALTER TABLE product_events ADD COLUMN route TEXT
  CHECK (route IS NULL OR route IN ('local', 'direct', 'tunnel'));
