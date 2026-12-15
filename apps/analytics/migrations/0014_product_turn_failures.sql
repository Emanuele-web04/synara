ALTER TABLE product_events ADD COLUMN failure TEXT
  CHECK (failure IS NULL OR length(failure) BETWEEN 2 AND 32);
ALTER TABLE product_events ADD COLUMN http_status INTEGER
  CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599);
