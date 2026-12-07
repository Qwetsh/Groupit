import { describe, it, expect } from 'vitest';
import React from 'react';
import { Document, Page, Text, pdf } from '@react-pdf/renderer';
import { PDFDocument } from 'pdf-lib';
import { attachSessionToPdf, readSessionFromPdf, withSession } from './pdfSession';

/** Un PDF produit comme ceux de Groupit (react-pdf). */
async function reactPdfBlob(): Promise<Blob> {
  const doc = React.createElement(Document, null,
    React.createElement(Page, { size: 'A4' }, React.createElement(Text, null, 'Suivi de stage — TEST')));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return pdf(doc as any).toBlob();
}

const SESSION = {
  version: '1.1',
  scenario: { id: 'sc-1', nom: 'Stage 3e — Élèves fictifs', type: 'suivi_stage', parametres: {} },
  affectations: [{ eleveId: 'e1', eleveNom: 'TEST1', elevePrenom: 'Chloé', eleveClasse: '3A' }],
};

describe('pdfSession', () => {
  it('relit la session jointe à un PDF react-pdf, accents compris', async () => {
    const withAttachment = await attachSessionToPdf(await reactPdfBlob(), SESSION);
    const read = await readSessionFromPdf(await withAttachment.arrayBuffer());
    expect(read).toEqual(SESSION);
  });

  it('garde les pages du PDF', async () => {
    const withAttachment = await attachSessionToPdf(await reactPdfBlob(), SESSION);
    const doc = await PDFDocument.load(await withAttachment.arrayBuffer());
    expect(doc.getPageCount()).toBe(1);
  });

  it('renvoie null pour un PDF sans session', async () => {
    const plain = await reactPdfBlob();
    expect(await readSessionFromPdf(await plain.arrayBuffer())).toBeNull();
  });

  it('ignore une autre pièce jointe', async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    await doc.attach(new TextEncoder().encode('{}'), 'autre.json', { mimeType: 'application/json' });
    expect(await readSessionFromPdf(await doc.save())).toBeNull();
  });

  it('withSession laisse le PDF tel quel sans session ou si la pièce jointe échoue', async () => {
    const plain = await reactPdfBlob();
    expect(await withSession(plain, undefined)).toBe(plain);
    const notAPdf = new Blob(['pas un pdf']);
    expect(await withSession(notAPdf, SESSION)).toBe(notAPdf);
  });
});
