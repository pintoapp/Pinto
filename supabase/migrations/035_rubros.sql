-- ============================================================
-- PINTÓ — 035: negocios de cualquier rubro
--
-- La app hablaba como si todos fueran bares y restaurantes ("la carta",
-- "reservar mesa", "postre de regalo"). Cada categoría ahora tiene un TIPO
-- que la app usa para elegir las palabras:
--   gastronomia  Carta · Reservar mesa · Pedir para retirar
--   tienda       Productos · Reservar para retirar
--   servicio     Servicios · Pedir turno
--   actividad    Actividades · Reservar lugar
-- Cada rubro puede tener palabras propias (catalog_label, booking_label):
-- un hotel "reserva habitación", una cancha "reserva cancha".
-- Y se suman rubros que no estaban (ropa, peluquería, hoteles, moteles,
-- lavaderos, salud, mascotas…).
--
-- Idempotente.
-- ============================================================

ALTER TABLE public.business_categories
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'tienda',
  -- Palabras propias del rubro cuando las del tipo no alcanzan (un hotel
  -- no "pide turno": reserva una habitación). NULL = las del tipo.
  ADD COLUMN IF NOT EXISTS catalog_label text,
  ADD COLUMN IF NOT EXISTS booking_label text;

DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_categories_kind_check') THEN
    ALTER TABLE public.business_categories ADD CONSTRAINT business_categories_kind_check
      CHECK (kind IN ('gastronomia', 'tienda', 'servicio', 'actividad'));
  END IF;
END;
$c$;

-- Las que ya estaban.
UPDATE public.business_categories SET kind = 'gastronomia' WHERE slug IN ('cafeteria', 'bar', 'heladeria', 'restaurante');
UPDATE public.business_categories SET kind = 'actividad'   WHERE slug IN ('gimnasio', 'cancha', 'cultural', 'experiencia');
UPDATE public.business_categories SET kind = 'tienda'      WHERE slug IN ('bicicleteria');
UPDATE public.business_categories SET catalog_label = 'Planes y clases', booking_label = 'Reservar clase' WHERE slug = 'gimnasio';
UPDATE public.business_categories SET catalog_label = 'Canchas', booking_label = 'Reservar cancha' WHERE slug = 'cancha';
UPDATE public.business_categories SET catalog_label = 'Entradas', booking_label = 'Reservar entrada' WHERE slug = 'cultural';

-- Rubros nuevos. sort_order deja la gastronomía primero, como hasta ahora.
INSERT INTO public.business_categories (name, slug, icon, sort_order, kind, catalog_label, booking_label) VALUES
  ('Pizzería y rotisería', 'pizzeria', '🍕', 10, 'gastronomia', NULL, NULL),
  ('Panadería y pastelería', 'panaderia', '🥐', 11, 'gastronomia', 'Productos', NULL),
  ('Cervecería', 'cerveceria', '🍻', 12, 'gastronomia', NULL, NULL),
  ('Comida rápida', 'comida-rapida', '🍔', 13, 'gastronomia', NULL, NULL),
  ('Boliche', 'boliche', '🪩', 14, 'actividad', 'Entradas', 'Reservar entrada'),
  ('Salón de eventos', 'salon-eventos', '🎉', 15, 'servicio', 'Salones', 'Consultar fecha'),
  ('Ropa y calzado', 'ropa', '👕', 20, 'tienda', NULL, NULL),
  ('Accesorios y regalos', 'regalos', '🎁', 21, 'tienda', NULL, NULL),
  ('Kiosco y almacén', 'almacen', '🛒', 22, 'tienda', NULL, NULL),
  ('Librería', 'libreria', '📚', 23, 'tienda', NULL, NULL),
  ('Tecnología', 'tecnologia', '📱', 24, 'tienda', NULL, NULL),
  ('Hogar y deco', 'hogar', '🛋️', 25, 'tienda', NULL, NULL),
  ('Mascotas', 'mascotas', '🐾', 26, 'tienda', NULL, NULL),
  ('Farmacia y perfumería', 'farmacia', '💊', 27, 'tienda', NULL, NULL),
  ('Óptica', 'optica', '👓', 28, 'tienda', NULL, 'Pedir turno'),
  ('Joyería y relojería', 'joyeria', '💍', 29, 'tienda', NULL, NULL),
  ('Ferretería', 'ferreteria', '🔨', 30, 'tienda', NULL, NULL),
  ('Florería', 'floreria', '💐', 31, 'tienda', NULL, NULL),
  ('Deportes', 'deportes', '🏀', 32, 'tienda', NULL, NULL),
  ('Juguetería', 'jugueteria', '🧸', 33, 'tienda', NULL, NULL),
  ('Vinoteca', 'vinoteca', '🍷', 34, 'tienda', NULL, NULL),
  ('Peluquería y barbería', 'peluqueria', '💈', 40, 'servicio', NULL, NULL),
  ('Estética y spa', 'estetica', '💆', 41, 'servicio', NULL, NULL),
  ('Uñas y pestañas', 'unas', '💅', 42, 'servicio', NULL, NULL),
  ('Tatuajes y piercing', 'tatuajes', '🖋️', 43, 'servicio', NULL, NULL),
  ('Salud', 'salud', '🩺', 44, 'servicio', NULL, NULL),
  ('Odontología', 'odontologia', '🦷', 45, 'servicio', NULL, NULL),
  ('Kinesiología', 'kinesiologia', '🦴', 46, 'servicio', NULL, NULL),
  ('Veterinaria', 'veterinaria', '🐶', 47, 'servicio', NULL, NULL),
  ('Lavadero de autos', 'lavadero-autos', '🚗', 48, 'servicio', NULL, 'Pedir turno'),
  ('Lavandería', 'lavanderia', '🧺', 49, 'servicio', NULL, 'Coordinar retiro'),
  ('Taller y servicio técnico', 'taller', '🔧', 50, 'servicio', NULL, NULL),
  ('Gomería', 'gomeria', '🛞', 51, 'servicio', NULL, NULL),
  ('Fotografía', 'fotografia', '📷', 52, 'servicio', NULL, 'Consultar fecha'),
  ('Hotel', 'hotel', '🏨', 60, 'servicio', 'Habitaciones', 'Reservar habitación'),
  ('Motel', 'motel', '🌙', 61, 'servicio', 'Habitaciones', 'Reservar habitación'),
  ('Cabañas y hostel', 'alojamiento', '🏡', 62, 'servicio', 'Alojamiento', 'Reservar'),
  ('Clases y talleres', 'clases', '🎓', 70, 'actividad', 'Clases', 'Reservar lugar'),
  ('Danza y yoga', 'danza', '🧘', 71, 'actividad', 'Clases', 'Reservar clase'),
  ('Pileta y natación', 'pileta', '🏊', 72, 'actividad', NULL, NULL),
  ('Turismo y excursiones', 'turismo', '🧭', 73, 'actividad', 'Excursiones', 'Reservar lugar'),
  ('Escape room y juegos', 'juegos', '🎳', 74, 'actividad', NULL, 'Reservar turno'),
  ('Coworking', 'coworking', '💻', 75, 'servicio', 'Espacios', 'Reservar lugar'),
  ('Otro', 'otro', '📍', 99, 'tienda', NULL, NULL)
ON CONFLICT (slug) DO UPDATE SET kind = EXCLUDED.kind, icon = EXCLUDED.icon, name = EXCLUDED.name,
  catalog_label = EXCLUDED.catalog_label, booking_label = EXCLUDED.booking_label, sort_order = EXCLUDED.sort_order;

-- Si la tabla tiene is_active, que las nuevas aparezcan.
DO $a$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'business_categories' AND column_name = 'is_active') THEN
    UPDATE public.business_categories SET is_active = true WHERE is_active IS DISTINCT FROM true
      AND slug IN ('pizzeria','panaderia','cerveceria','comida-rapida','boliche','salon-eventos','ropa','regalos','almacen','libreria','tecnologia','hogar','mascotas','farmacia','optica','joyeria','ferreteria','floreria','deportes','jugueteria','vinoteca','peluqueria','estetica','unas','tatuajes','salud','odontologia','kinesiologia','veterinaria','lavadero-autos','lavanderia','taller','gomeria','fotografia','hotel','motel','alojamiento','clases','danza','pileta','turismo','juegos','coworking','otro');
  END IF;
END;
$a$;
