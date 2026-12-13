-- بيانات تجريبية وهمية بالكامل للتشغيل المحلي فقط.
INSERT OR IGNORE INTO categories (id, name, description, icon) VALUES
  (1, 'محاضرات تجريبية', 'تصنيف وهمي للتجربة المحلية', '📚'),
  (2, 'مقالات تجريبية', 'تصنيف وهمي للتجربة المحلية', '📝');

INSERT OR IGNORE INTO materials
  (id, title, description, author, category_id, category_name, content_type, status, keywords)
VALUES
  (1, 'مادة تجريبية', 'محتوى وهمي لاختبار العرض والبحث', 'مؤلف تجريبي',
   1, 'محاضرات تجريبية', 'audio', 'published', '["تجربة"]');

INSERT OR IGNORE INTO lectures (id, title, mosque, status) VALUES
  (1, 'محاضرة تجريبية', 'مكان تجريبي', 'scheduled');
