-- SisTI 1.5.3: categorias de falha para Informática e Vídeo e segurança.
-- Antes, esses grupos só tinham "Outros" na abertura do chamado.
-- Idempotente: não duplica códigos já cadastrados; grupos inativos ou inexistentes são ignorados.
SET search_path = sisti, public;

INSERT INTO categoria_falha (codigo, nome, grupo_id)
SELECT c.codigo, c.nome, g.id FROM (VALUES
  ('INF-NAOLIGA','Não liga','INF'),('INF-LENTIDAO','Lentidão/travamento','INF'),
  ('INF-MONITOR','Monitor/vídeo','INF'),('INF-PERIF','Teclado/mouse','INF'),
  ('INF-DISCO','Disco/SSD','INF'),('INF-SO','Sistema operacional','INF'),
  ('INF-REDE','Sem rede/internet','INF'),
  ('VID-SEMIMAGEM','Câmera sem imagem','VID'),('VID-GRAVACAO','Falha de gravação (DVR/NVR)','VID'),
  ('VID-DISCO','HD do gravador','VID'),('VID-CABO','Cabo/conector/fonte','VID'),
  ('VID-ACESSO','Acesso remoto','VID')
) c(codigo, nome, grupo) JOIN grupo_produto g ON g.codigo = c.grupo AND g.ativo
ON CONFLICT (codigo) DO NOTHING;
