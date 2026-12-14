// Trocar PIN: a recifragem mora em db.ts (Db.rekey), junto do esquema de chaves opacas.
import type { Db } from './db';
import type { VaultHeader } from './vault';

/** Com `faceIdPrf`, o Face ID continua valendo com a chave nova; sem ele, o registro do Face ID é apagado
 *  (guardaria a chave velha). Se algo não decifra, lança erro antes de gravar e nada muda. */
export const changePin = (db: Db, newPin: string, faceIdPrf?: ArrayBuffer): Promise<{ key: CryptoKey; header: VaultHeader }> =>
  db.rekey(newPin, faceIdPrf);
