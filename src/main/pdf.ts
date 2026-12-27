import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { BrowserWindow } from 'electron'

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Saves plain text as a one-column A4 PDF, such as a cover letter to upload,
 * and answers its path. Drawn in a window nobody sees, with scripts off.
 */
export async function writePdf(dir: string, name: string, heading: string, text: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const paragraphs = text
    .trim()
    .split(/\n{2,}/)
    .map(part => `<p>${escape(part.trim()).replace(/\n/g, '<br>')}</p>`)
    .join('')
  const html = `<!doctype html><meta charset="utf-8"><style>body{font:11.5pt/1.5 Helvetica,Arial,sans-serif;color:#111;margin:0}h1{font-size:15pt;margin:0 0 16pt}p{margin:0 0 10pt}</style>${heading.trim() ? `<h1>${escape(heading.trim())}</h1>` : ''}${paragraphs}`
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false } })
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await win.webContents.printToPDF({ pageSize: 'A4', margins: { top: 0.9, bottom: 0.9, left: 0.9, right: 0.9 } })
    const path = join(dir, `${name.replace(/[^\w .()-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Document'}.pdf`)
    await writeFile(path, pdf)
    return path
  } finally {
    win.destroy()
  }
}
