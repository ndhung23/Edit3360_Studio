import { execFile } from "child_process";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import type { DigitizedDesign, StitchCommand } from "@/types/embroidery";
import { decodeDstBuffer, exportDstBuffer } from "@/lib/server/exporters/dstExporter";

const execFileAsync = promisify(execFile);

function escapePsString(val: string): string {
  return val.replace(/'/g, "''");
}

async function runWilcomComConvert(inputPath: string, outputPath: string): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("Wilcom COM automation is only supported on Windows hosts.");
  }

  const progId = process.env.WILCOM_COM_PROGID || "Wilcom.Application";
  const psScript = `
$ErrorActionPreference = 'Stop'
$app = $null
try {
  $app = New-Object -ComObject '${escapePsString(progId)}'
  $app.Visible = $false
  $doc = $app.Documents.Open('${escapePsString(inputPath)}')
  $doc.SaveAs('${escapePsString(outputPath)}')
  $doc.Close($false)
} finally {
  if ($app -ne $null) {
    try { $app.Quit() } catch {}
  }
}
`;

  await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    { timeout: 60000 }
  );
}

export async function importEmbViaCom(embBuffer: Buffer): Promise<StitchCommand[]> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit3360-emb-in-"));
  const inEmb = path.join(tmpDir, "input.emb");
  const outDst = path.join(tmpDir, "output.dst");

  try {
    await fs.writeFile(inEmb, embBuffer);
    await runWilcomComConvert(inEmb, outDst);
    const dstBuf = await fs.readFile(outDst);
    const { commands } = decodeDstBuffer(dstBuf);
    return commands;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function exportEmbViaCom(design: DigitizedDesign): Promise<Buffer> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "edit3360-emb-out-"));
  const inDst = path.join(tmpDir, "input.dst");
  const outEmb = path.join(tmpDir, "output.emb");

  try {
    const dstBuf = exportDstBuffer(design);
    await fs.writeFile(inDst, dstBuf);
    await runWilcomComConvert(inDst, outEmb);
    return await fs.readFile(outEmb);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
