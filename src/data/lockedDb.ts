import { openVaultStore, type VaultStore } from './db';

/** O banco antes de destravar: só o store 'vault' (cabeçalho do cofre e registro do Face ID), que fica sem cifra. */
export type LockedDb = VaultStore;

export const openLocked = (name = 'gastos'): Promise<LockedDb> => openVaultStore(name);
