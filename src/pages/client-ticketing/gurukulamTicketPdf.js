// Local PDF export. Only ticket fields and images already authorised by the
// existing Head Office endpoints are included; nothing is sent to a third party.
const encoder = new TextEncoder();
const ascii = (value) => encoder.encode(value);
const pdfPageWidth = 595.28;
const pdfPageHeight = 841.89;
const pixelWidth = 1190;
const pixelHeight = 1684;

async function toJpeg(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
  if (!blob) throw new Error('Could not create report image.');
  return new Uint8Array(await blob.arrayBuffer());
}

export function jpegPagesToPdf(jpegs) {
  if (!jpegs.length) throw new Error('The report has no pages.');
  const parts = [];
  const offsets = [0];
  let length = 0;
  const write = (input) => {
    const bytes = typeof input === 'string' ? ascii(input) : input;
    parts.push(bytes);
    length += bytes.byteLength;
  };
  const object = (id, value, stream) => {
    offsets[id] = length;
    write(id + ' 0 obj\n' + value);
    if (stream) { write('\nstream\n'); write(stream); write('\nendstream'); }
    write('\nendobj\n');
  };
  write('%PDF-1.4\n');
  write(new Uint8Array([37, 226, 227, 207, 211, 10]));
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = jpegs.map((_, i) => (3 + i * 3) + ' 0 R');
  object(2, '<< /Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + '] >>');
  jpegs.forEach((jpeg, i) => {
    const id = 3 + i * 3;
    object(id, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pdfPageWidth + ' ' + pdfPageHeight
      + '] /Resources << /XObject << /PageImage ' + (id + 1) + ' 0 R >> >> /Contents ' + (id + 2) + ' 0 R >>');
    object(id + 1, '<< /Type /XObject /Subtype /Image /Width ' + pixelWidth + ' /Height ' + pixelHeight
      + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.byteLength + ' >>', jpeg);
    const body = ascii('q\n' + pdfPageWidth + ' 0 0 ' + pdfPageHeight + ' 0 0 cm\n/PageImage Do\nQ');
    object(id + 2, '<< /Length ' + body.byteLength + ' >>', body);
  });
  const crossReference = length;
  write('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (const offset of offsets.slice(1)) write(String(offset).padStart(10, '0') + ' 00000 n \n');
  write('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + crossReference + '\n%%EOF\n');
  return new Blob(parts, { type: 'application/pdf' });
}

function reportPage(reference) {
  const canvas = document.createElement('canvas');
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Unable to render the PDF.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  ctx.fillStyle = '#004ac6';
  ctx.fillRect(0, 0, pixelWidth, 18);
  ctx.font = 'bold 45px sans-serif';
  ctx.fillText('Gurukulam Ticketing System', 68, 108);
  ctx.font = '28px sans-serif';
  ctx.fillStyle = '#434655';
  ctx.fillText('Ticket ' + reference + '  ·  Read-only Help Desk', 68, 160);
  return { canvas, ctx };
}

const wrap = (ctx, input, width) => {
  const output = [];
  for (const line of String(input).split(/\r?\n/)) {
    let part = '';
    for (const word of line.split(/\s+/)) {
      if (part && ctx.measureText(part + ' ' + word).width > width) {
        output.push(part); part = '';
      }
      if (ctx.measureText(word).width > width) {
        for (const character of word) {
          if (part && ctx.measureText(part + character).width > width) { output.push(part); part = ''; }
          part += character;
        }
      } else part = part ? part + ' ' + word : word;
    }
    output.push(part);
  }
  return output;
};

export async function downloadGurukulamTicketPdf(reference, fields, photos) {
  const pages = [];
  let page = reportPage(reference);
  let y = 240;
  async function newPage() { pages.push(await toJpeg(page.canvas)); page = reportPage(reference); y = 240; }
  for (const [label, value] of fields) {
    if (!value || value === '—') continue;
    if (y > pixelHeight - 164) await newPage();
    page.ctx.fillStyle = '#004ac6';
    page.ctx.font = 'bold 25px sans-serif';
    page.ctx.fillText(label, 68, y);
    y += 42;
    page.ctx.font = '27px sans-serif';
    for (const line of wrap(page.ctx, value, pixelWidth - 136)) {
      if (y > pixelHeight - 100) { await newPage(); page.ctx.font = '27px sans-serif'; }
      page.ctx.fillStyle = '#191b23';
      page.ctx.fillText(line, 68, y);
      y += 38;
    }
    y += 26;
  }
  pages.push(await toJpeg(page.canvas));
  for (const { label, blob } of photos) {
    const bitmap = await createImageBitmap(blob);
    try {
      page = reportPage(reference);
      page.ctx.font = 'bold 29px sans-serif';
      page.ctx.fillStyle = '#191b23';
      page.ctx.fillText(label, 68, 240);
      const ratio = Math.min((pixelWidth - 136) / bitmap.width, (pixelHeight - 360) / bitmap.height);
      page.ctx.drawImage(bitmap, 68, 280, bitmap.width * ratio, bitmap.height * ratio);
      pages.push(await toJpeg(page.canvas));
    } finally { bitmap.close(); }
  }
  const url = URL.createObjectURL(jpegPagesToPdf(pages));
  const a = document.createElement('a');
  a.href = url;
  a.download = reference.replace(/[^a-z0-9_-]/gi, '-') + '-ticket-report.pdf';
  document.body.append(a);
  a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
