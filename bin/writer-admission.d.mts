export const WRITER_SURFACES: readonly string[];
export function verifyWriterAdmission(
  dataDir: string,
  expectedSurfaces: readonly string[],
  rawEnv: NodeJS.ProcessEnv,
): boolean;
