import { execFile } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const projectDatabaseName = 'splunk-ai-dashboard.sqlite'

export function validProjectName(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= 80 &&
    !value.endsWith('.') && !/[<>:"/\\|?*]/.test(value) && [...value].every((character) => character.charCodeAt(0) >= 32) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value)
}

export function lockProjectDatabase(file: string) {
  const lock = new DatabaseSync(`${file}-lock`)
  try {
    lock.exec('BEGIN EXCLUSIVE')
    return lock
  } catch {
    lock.close()
    throw new Error('別のダッシュボードでこのプロジェクトを開いています。')
  }
}

export function chooseProjectFolder(initialDirectory: string): Promise<string | undefined> {
  if (process.platform !== 'win32') return Promise.reject(new Error('フォルダー選択にはWindowsのローカル環境が必要です。'))
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class ProjectFolderPicker
{
    private const uint PickFolders = 0x20;
    private const uint ForceFileSystem = 0x40;
    private const uint FileSystemPath = 0x80058000;
    private const int Cancelled = unchecked((int)0x800704C7);

    [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
    }

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);

    public static string Select(IntPtr owner, string initialDirectory, string title)
    {
        var dialogClass = Type.GetTypeFromCLSID(new Guid("dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7"));
        var dialog = (IFileDialog)Activator.CreateInstance(dialogClass);
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | PickFolders | ForceFileSystem);
        dialog.SetTitle(title);
        var shellItemId = typeof(IShellItem).GUID;
        IShellItem initialFolder;
        SHCreateItemFromParsingName(initialDirectory, IntPtr.Zero, ref shellItemId, out initialFolder);
        dialog.SetFolder(initialFolder);

        var result = dialog.Show(owner);
        if (result == Cancelled) return null;
        Marshal.ThrowExceptionForHR(result);
        IShellItem selected;
        dialog.GetResult(out selected);
        string path;
        selected.GetDisplayName(FileSystemPath, out path);
        return path;
    }
}
'@
    $owner = [System.Windows.Forms.Form]::new()
    $owner.ShowInTaskbar = $false
    $owner.TopMost = $true
    try {
      $folder = [ProjectFolderPicker]::Select($owner.Handle, $env:DASHBOARD_PROJECT_PICKER_START, '作成済みのプロジェクトフォルダーを選択')
      if ($folder) { [Console]::Write($folder) }
    } finally {
      $owner.Dispose()
    }`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', encoded], {
      windowsHide: true, encoding: 'utf8', timeout: 120_000, env: { ...process.env, DASHBOARD_PROJECT_PICKER_START: initialDirectory },
    }, (error, stdout) => {
      if (error) reject(new Error('Windowsのフォルダー選択を開けませんでした。'))
      else resolve(stdout || undefined)
    })
  })
}

export function validateProjectDatabase(folder: string, legacyDatabasePaths: string[]): string {
  const file = path.join(folder, projectDatabaseName)
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error('選択したフォルダーにプロジェクトのSQLiteファイルがありません。')
  const resolved = realpathSync(file)
  if (path.dirname(resolved) !== folder) throw new Error('プロジェクトのSQLiteファイルは選択したフォルダー内に置いてください。')
  const selectedFile = statSync(resolved, { bigint: true })
  if (legacyDatabasePaths.some((legacy) => {
    if (!existsSync(legacy)) return false
    if (realpathSync(legacy) === resolved) return true
    const original = statSync(legacy, { bigint: true })
    return selectedFile.ino !== 0n && original.dev === selectedFile.dev && original.ino === selectedFile.ino
  })) {
    throw new Error('既存の共通DBを使用中です。引き継いだ分析は FirstLog フォルダーを選んでください。')
  }
  const db = new DatabaseSync(resolved, { readOnly: true })
  try {
    const tables = db.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name IN ('analysis_tasks','analysis_results','investigation_cycles','dashboard_settings')").get()
    if (tables?.count !== 4) throw new Error('ダッシュボードのプロジェクト形式を確認できません。')
  } finally { db.close() }
  return resolved
}
