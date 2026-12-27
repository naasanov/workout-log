-- Record resets: a marker that makes a variation's record, est. 1RM and PR flags count only the points
-- after it. Older points are kept. after_history_id is the newest point id when the marker was placed,
-- so a point logged in the marker's own second counts only if it was created after the marker.
CREATE TABLE IF NOT EXISTS variation_record_resets (
  reset_id INT AUTO_INCREMENT PRIMARY KEY,
  variation_id INT NOT NULL,
  reset_at DATETIME NOT NULL,
  reason ENUM('manual','type_change') NOT NULL DEFAULT 'manual',
  after_history_id INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_resets_variation (variation_id, reset_at),
  FOREIGN KEY (variation_id) REFERENCES variations(variation_id) ON DELETE CASCADE
);
