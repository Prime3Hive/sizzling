import { printHtml } from './printHtml';

export const exportStaffProfilePDF = async (profileElement: HTMLElement, staffName: string) => {
  try {
    const [{ captureElement, canvasToPdfImage, savePdf }, { jsPDF }] = await Promise.all([
      import('./htmlToPdf'),
      import('./exportLibs').then((m) => m.loadJsPdf()),
    ]);
    // captureElement pins the layout window and scroll offset and clamps the
    // scale to the platform canvas limit, so this behaves the same on a phone.
    const canvas = await captureElement(profileElement, { scale: 2 });

    const { data: imgData, format } = canvasToPdfImage(canvas);
    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
    });

    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pdfWidth;
    const imgHeight = (canvas.height * pdfWidth) / canvas.width;

    let heightLeft = imgHeight;
    let position = 0;

    // The alias makes jsPDF store the picture once and reuse it on each page.
    pdf.addImage(imgData, format, 0, position, imgWidth, imgHeight, 'profile', 'FAST');
    heightLeft -= pdfHeight;

    while (heightLeft > 0) {
      position = heightLeft - imgHeight;
      pdf.addPage();
      pdf.addImage(imgData, format, 0, position, imgWidth, imgHeight, 'profile', 'FAST');
      heightLeft -= pdfHeight;
    }

    return savePdf(pdf, `staff-profile-${staffName.replace(/\s+/g, '-').toLowerCase()}.pdf`);
  } catch (error) {
    console.error('Error generating staff profile PDF:', error);
    // Surface the real reason (e.g. canvas too large on this device) instead of
    // flattening every failure into the same opaque message.
    throw new Error(
      error instanceof Error && error.message
        ? error.message
        : 'Failed to generate staff profile PDF',
    );
  }
};

export const printStaffProfile = (profileElement: HTMLElement): boolean =>
  printHtml(profileElement.outerHTML, {
    title: 'Staff Profile',
    styles: `
      * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      body { margin: 0; padding: 0; background: #fff; }
      @page { size: A4 portrait; margin: 0; }
      @media print {
        body { margin: 0; }
        html, body { width: 210mm; height: 297mm; }
      }
    `,
  });
