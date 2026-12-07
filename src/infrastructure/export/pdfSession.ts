// ============================================================
// SESSION JOINTE AU PDF
// Le PDF exporté emporte la session (élèves, enseignants, jurys,
// affectations, stages) en pièce jointe : réimporter le PDF dans Groupit,
// sur n'importe quel poste, suffit pour retravailler les groupes.
// ============================================================

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';

/** Nom de la pièce jointe, reconnu à la lecture. */
export const SESSION_ATTACHMENT_NAME = 'groupit-session.json';

/** Joint la session au PDF et renvoie le nouveau PDF. */
export async function attachSessionToPdf(pdf: Blob, session: unknown): Promise<Blob> {
  const doc = await PDFDocument.load(await pdf.arrayBuffer(), { updateMetadata: false });
  const json = new TextEncoder().encode(JSON.stringify(session));
  await doc.attach(json, SESSION_ATTACHMENT_NAME, {
    mimeType: 'application/json',
    description: 'Session Groupit : importez ce PDF dans Groupit pour retravailler les groupes.',
    creationDate: new Date(),
    modificationDate: new Date(),
  });
  const bytes = await doc.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}

/**
 * Joint la session si elle est fournie. Un échec ne bloque jamais le PDF :
 * il part sans pièce jointe.
 */
export async function withSession(pdf: Blob, session: unknown | undefined): Promise<Blob> {
  if (!session) return pdf;
  try {
    return await attachSessionToPdf(pdf, session);
  } catch (err) {
    console.warn('[pdfSession] Session non jointe au PDF :', err);
    return pdf;
  }
}

function decodeName(value: unknown): string | undefined {
  if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText();
  return undefined;
}

/** Parcourt l'arbre des noms (Names / Kids) des fichiers joints. */
function collectEmbeddedFiles(node: PDFDict, out: Array<{ name: string; spec: PDFDict }>, depth = 0): void {
  if (depth > 10) return;
  const names = node.lookup(PDFName.of('Names'));
  if (names instanceof PDFArray) {
    for (let i = 0; i + 1 < names.size(); i += 2) {
      const name = decodeName(names.lookup(i));
      const spec = names.lookup(i + 1);
      if (name && spec instanceof PDFDict) out.push({ name, spec });
    }
  }
  const kids = node.lookup(PDFName.of('Kids'));
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict) collectEmbeddedFiles(kid, out, depth + 1);
    }
  }
}

/**
 * Lit la session jointe à un PDF exporté par Groupit.
 * Renvoie null si le PDF n'en contient pas (PDF d'une autre source,
 * ou réenregistré par un outil qui retire les pièces jointes).
 */
export async function readSessionFromPdf(bytes: ArrayBuffer | Uint8Array): Promise<unknown | null> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  const namesDict = doc.catalog.lookup(PDFName.of('Names'));
  if (!(namesDict instanceof PDFDict)) return null;
  const embedded = namesDict.lookup(PDFName.of('EmbeddedFiles'));
  if (!(embedded instanceof PDFDict)) return null;

  const files: Array<{ name: string; spec: PDFDict }> = [];
  collectEmbeddedFiles(embedded, files);
  const found = files.find(f => f.name === SESSION_ATTACHMENT_NAME);
  if (!found) return null;

  const ef = found.spec.lookup(PDFName.of('EF'));
  if (!(ef instanceof PDFDict)) return null;
  const stream = ef.lookup(PDFName.of('F'));
  if (!(stream instanceof PDFRawStream)) return null;

  const text = new TextDecoder().decode(decodePDFRawStream(stream).decode());
  return JSON.parse(text);
}
