; DigiLog - Inno Setup installer definition
; Builds a customer-facing Setup.exe that installs DigiLog + a private bundled
; PostgreSQL as auto-starting Windows services, with no prerequisites.
; See tasks/EXE-PACKAGING-PLAN.md (M5).
;
; Compile with Inno Setup 6:   ISCC.exe /DStageDir=<staging> /DAppVersion=1.0.0 installer\DigiLog.iss
; The staging dir is produced by scripts/build-installer.ps1 and must contain:
;   runtime\   pgsql\   service\   scripts\
;
; NOTE: this .iss is authored + reviewed here, but COMPILING it to Setup.exe
; requires Inno Setup on a build machine, and TEST-INSTALLING requires admin.
; Those two steps run on the build/customer machine, not in this repo.

#ifndef StageDir
  #define StageDir "..\dist\stage"
#endif
#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif
; Where the finished Setup.exe is written. build-installer.ps1 passes this as
; /DOutputDir=<repo>\dist so its sign step + final message find the exe. When
; ISCC is run by hand without the define, fall back to Inno's default Output\.
#ifndef OutputDir
  #define OutputDir "Output"
#endif

[Setup]
; The product is shown as "FMS" (2026-10-14, operator). Only what a person SEES
; changed: AppId, the install folder, C:\ProgramData\DigiLog, the service names
; (DigiLogDB / DigiLogAPI) and DigiLog.url are UNCHANGED on purpose - upgrade
; detection, the scripts and an existing install's data all depend on them.
AppId={{8F3B2C71-1A4D-4E9A-9C2B-DIGILOG000001}
AppName=FMS
AppVerName=FMS {#AppVersion}
AppVersion={#AppVersion}
AppPublisher=Controlytics
DefaultDirName={autopf}\DigiLog
DefaultGroupName=FMS
DisableProgramGroupPage=yes
UninstallDisplayName=FMS
; fms.ico = the dot ring of the logo. app.js here showed a blank page in Installed apps.
SetupIconFile=fms.ico
UninstallDisplayIcon={app}\fms.ico
OutputDir={#OutputDir}
OutputBaseFilename=FMS-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Windows 10 / Server 2016 or newer. Below this the Universal CRT
; (api-ms-win-crt-*.dll, imported by the bundled PostgreSQL binaries) is not
; in-box and needs KB2999226, which we do not ship. Declaring the floor makes
; Setup refuse cleanly instead of failing later inside install.ps1.
MinVersion=10.0
SetupLogging=yes

[Files]
; KEEP THIS ENTRY FIRST. With SolidCompression=yes the archive decompresses in
; [Files] order, so a file pulled by ExtractTemporaryFile() from further down would
; force Setup to decompress the whole ~1 GB payload before PrepareToInstall() could
; run it. First = extracted immediately.
; dontcopy: carried inside Setup, run by PrepareToInstall(), never placed in {app}.
; The bundled PostgreSQL binaries (postgres/initdb/pg_ctl/pg_dump/openssl) import
; VCRUNTIME140.dll, vcruntime140_1.dll and msvcp140.dll, which are NOT part of
; Windows. node.exe, the Prisma query engine and bcrypt static-link the CRT and
; do not need this.
Source: "{#StageDir}\prereq\VC_redist.x64.exe"; Flags: dontcopy

; Program payload -> {app}. Split so upgrades handle running processes correctly:
;  - pgsql (bundled PostgreSQL binaries): onlyifdoesntexist. On upgrade the DB
;    service stays RUNNING (postgres.exe would be locked), and we WANT it up so
;    upgrade.ps1 can pg_dump a live backup before migrating. Skipping the copy on
;    upgrade both avoids the file lock and preserves the working PG binaries.
;    (A future PostgreSQL binary bump is a special, out-of-band migration.)
;  - runtime + service + scripts: ignoreversion (replaced every upgrade). These
;    are freed by stopping DigiLogAPI in PrepareToInstall() BEFORE this copy runs.
Source: "{#StageDir}\pgsql\*";   DestDir: "{app}\pgsql";   Flags: recursesubdirs createallsubdirs onlyifdoesntexist
Source: "{#StageDir}\runtime\*"; DestDir: "{app}\runtime"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\service\*"; DestDir: "{app}\service"; Flags: recursesubdirs createallsubdirs ignoreversion
; OpenSSL CLI, kept OUT of {app}\pgsql on purpose: it carries libcrypto/libssl DLLs
; under the same filenames PostgreSQL uses but at a different patch level, and
; overwriting the database's own crypto libraries to obtain a CLI is not acceptable.
; install.ps1 resolves openssl from here. PostgreSQL ships no openssl.exe of its own.
Source: "{#StageDir}\openssl\*"; DestDir: "{app}\openssl"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\scripts\*"; DestDir: "{app}\scripts"; Flags: recursesubdirs createallsubdirs ignoreversion
; The tablet app, so one Setup.exe carries everything a site needs. Copied to the
; tablet by hand (with rootCA.pem from the certificate shortcut) and installed there.
Source: "{#StageDir}\tablet\*"; DestDir: "{app}\tablet"; Flags: recursesubdirs createallsubdirs ignoreversion

; The FMS picture of the shortcuts below and of Installed apps.
Source: "fms.ico"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
; Shortcuts made by installers before the FMS rename (<= 1.1.2). Without this an
; upgraded machine shows both a "DigiLog" and an "FMS" Start-menu group.
Type: filesandordirs; Name: "{commonprograms}\DigiLog"
Type: files; Name: "{commondesktop}\DigiLog.lnk"

[Dirs]
; Data root - survives upgrades + uninstall. No Permissions here (WAPT-49, 2026-12-22,
; DECISIONS #110): "service-modify" let every Windows service change it, and nothing FMS
; runs needs it (the database, the API and the scheduled tasks run as SYSTEM). install.ps1
; locks the data root itself (SYSTEM + Administrators; Users may list it) on a first install,
; upgrade.ps1 on every upgrade (scripts\secure-paths.ps1, Protect-DigilogDataRoot).
Name: "{commonappdata}\DigiLog"
Name: "{commonappdata}\DigiLog\db"
Name: "{commonappdata}\DigiLog\uploads"
Name: "{commonappdata}\DigiLog\logs"
Name: "{commonappdata}\DigiLog\config"

[Icons]
; Start-menu + desktop shortcut open the app in the default browser. The icon is set on the
; SHORTCUT: a .url has none of its own (blank page), and apply-addresses.ps1 rewrites that file.
Name: "{group}\FMS"; Filename: "{app}\DigiLog.url"; IconFilename: "{app}\fms.ico"
Name: "{group}\Uninstall FMS"; Filename: "{uninstallexe}"
Name: "{commondesktop}\FMS"; Filename: "{app}\DigiLog.url"; IconFilename: "{app}\fms.ico"; Tasks: desktopicon
Name: "{group}\Install tablet certificate (rootCA.pem)"; Filename: "{commonappdata}\DigiLog\certs"; Comment: "Copy rootCA.pem to the tablet and install it under Settings > Security > Install certificate"
Name: "{group}\Tablet app (FMS.apk)"; Filename: "{app}\tablet"; Comment: "Copy FMS.apk to the tablet and install it (install the certificate first)"
; The ONE file for this server's names / IPs / port, and the action that applies it
; (certificate, port, allowed origins, firewall, restart). apply-addresses.cmd asks for
; Administrator itself. tasks/AUTO-IP-RECOVERY-PLAN.md, Part 3.
Name: "{group}\Edit server addresses"; Filename: "{app}\scripts\edit-addresses.cmd"; Comment: "Change the server's IP, name or port, then run Apply server addresses"
Name: "{group}\Apply server addresses"; Filename: "{app}\scripts\apply-addresses.cmd"; Comment: "Apply digilog-addresses.ini: certificate, port, allowed origins, firewall, restart"
; Switch to a company / bought HTTPS certificate (.pfx, or .crt + .key) or back to the
; FMS's own: checked first, rolled back automatically. Asks for Administrator itself.
Name: "{group}\Change SSL certificate"; Filename: "{app}\scripts\set-certificate.cmd"; Comment: "Use a certificate from IT (checked first, rolled back if FMS does not start), or go back to the FMS certificate"
; Restore the database from a nightly / pre-upgrade / downloaded backup of any size
; (the in-app restore stops at 100 MB). Asks for Administrator itself. D-DB-6.
Name: "{group}\Restore database from backup"; Filename: "{app}\scripts\restore-database.cmd"; Comment: "Replace the database with a backup file (safety backup first; see the restore guide)"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"

; No [Run] section. install.ps1 / upgrade.ps1 are run from CurStepChanged(ssPostInstall)
; below, through run-setup-script.iss, because a [Run] entry's exit code is never
; checked and its command line is written to Setup's log (it held the password).

[UninstallRun]
; Pre-uninstall: stop + remove services. Data is preserved (see uninstall.ps1).
Filename: "powershell.exe"; \
  Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\uninstall.ps1"" -InstallDir ""{app}"""; \
  RunOnceId: "DigiLogServices"; Flags: runhidden waituntilterminated

#include "run-setup-script.iss"
#include "setup-rules.iss"

[Code]
var
  { Fresh install only (skipped on upgrade), in this order after the folder page:
    the database administrator (PostgreSQL superuser) name + password, the FMS
    database account's password, then the superadmin password (2026-12-04). }
  DbAdminPage: TInputQueryWizardPage;
  DbAppPage: TInputQueryWizardPage;
  AdminPage: TInputQueryWizardPage;
  { Then (2026-12-04) the names people type to reach the server, and the HTTPS
    certificate: the FMS's own, or one from IT in the format IT sent - one file
    page per format, then its password. Applied by install.ps1 once FMS runs. }
  ServerPage: TInputQueryWizardPage;
  CertKindPage: TInputOptionWizardPage;
  PfxPage: TInputFileWizardPage;
  PemPage: TInputFileWizardPage;
  P7bPage: TInputFileWizardPage;
  CertPasswordPage: TInputQueryWizardPage;
  IsUpgradeFlag: Boolean;

{ Written by install.ps1 when a first install starts on an EMPTY data root and
  deleted once the database is migrated and seeded. Present next to digilog.env
  = a first install stopped before its database was complete. }
function IncompleteFirstInstallMarker: String;
begin
  Result := ExpandConstant('{commonappdata}\DigiLog\config\install-incomplete');
end;

{ INF-01(c) (security assessment 2026-12-10): Windows' record that FMS was installed
  with this data root (setup-rules.iss FmsInstallRecordedFor says which keys). }
function FmsInstallRecorded: Boolean;
begin
  Result := FmsInstallRecordedFor(SetupDataRoot);
end;

{ An install is an UPGRADE iff the data-root env file already exists. That file
  holds the generated secrets + DB connection and only ever exists after a prior
  successful install; it lives in ProgramData and survives program replacement. }
function IsUpgrade: Boolean;
begin
  Result := IsUpgradeFlag;
end;

function GetDriveTypeW(lpRootPathName: String): Cardinal;
  external 'GetDriveTypeW@kernel32.dll stdcall';

{ 2026-12-08 (operator): a FRESH install keeps a copy of every downloaded report in
  D:\FMS-reports (install.ps1 step 0d, scripts\data-folders.ps1). FMS writes it as
  SYSTEM, which cannot see a mapped network drive, so D: must be a local fixed disk.
  Database backups are in the data root's backups folder again since 2026-12-14
  (the approved OQ script TS-01 12.12, DECISIONS #72). '' = usable.
  GetDriveType: 1 = no such drive, 3 = fixed, 4 = network. }
function DataDriveProblem: String;
var
  DriveType: Cardinal;
begin
  Result := '';
  DriveType := GetDriveTypeW('D:\');
  if DriveType = 3 then
  begin
    if not DirExists('D:\') then Result := 'drive D: is not ready.';
  end
  else if DriveType = 1 then
    Result := 'this server has no drive D:.'
  else if DriveType = 4 then
    Result := 'drive D: is a network drive. FMS runs as SYSTEM, which cannot see a mapped drive.'
  else
    Result := 'drive D: is not a local disk of this server.';
end;

{ Refuse a fresh install at once, before any page, when D: cannot hold the report
  copies (install.ps1 checks the same again). An upgrade is not refused: it keeps the
  folder digilog.env names, or the data root when D: is unusable. }
function InitializeSetup: Boolean;
var
  Problem: String;
begin
  Result := True;
  if FileExists(ExpandConstant('{commonappdata}\DigiLog\config\digilog.env')) then Exit;
  Problem := DataDriveProblem;
  if Problem <> '' then
  begin
    SuppressibleMsgBox('FMS cannot be installed on this computer: ' + Problem + #13#10#13#10 +
      'FMS keeps a copy of every downloaded report in D:\FMS-reports, so the server ' +
      'needs a local disk D:.', mbCriticalError, MB_OK, IDOK);
    Result := False;
  end;
end;

{ File-dialog filters of the certificate pages. }
function CertFileFilter: String;
begin
  Result := 'Certificates (*.crt;*.cer;*.pem;*.der;*.p7b;*.p7c)|*.crt;*.cer;*.pem;*.der;*.p7b;*.p7c|All files|*.*';
end;

function KeyFileFilter: String;
begin
  Result := 'Private keys (*.key;*.pem;*.der)|*.key;*.pem;*.der|All files|*.*';
end;

procedure InitializeWizard;
begin
  SetupDataRoot := ExpandConstant('{commonappdata}\DigiLog');
  IsUpgradeFlag := FileExists(ExpandConstant('{commonappdata}\DigiLog\config\digilog.env'));

  { The database pages. Neither password goes on a command line: Setup hands them
    to install.ps1 in environment variables (AddSetupScriptSecret), and the
    scripts never print them. The rules match install.ps1 / provision-db.ps1. }
  DbAdminPage := CreateInputQueryPage(wpSelectDir,
    'Database administrator',
    'Create the administrator account of the FMS database server.',
    'Setup installs a new database server (PostgreSQL) with the FMS database DFMS (named ' +
    '"dfms" inside PostgreSQL). Choose the name and the password of its administrator ' +
    '(PostgreSQL superuser). FMS itself never signs in with this account and Setup does not ' +
    'store this password anywhere: write it down and keep it safe. IT needs it only for ' +
    'database maintenance.' + #13#10 +
    'Name: lower-case letters, digits and _. Password: at least 8 characters with an ' +
    'upper-case letter, a lower-case letter, a number and a special character; no spaces.');
  DbAdminPage.Add('Administrator name:', False);
  DbAdminPage.Add('Password:', True);
  DbAdminPage.Add('Confirm password:', True);
  DbAdminPage.Values[0] := 'postgres';

  DbAppPage := CreateInputQueryPage(DbAdminPage.ID,
    'FMS database account',
    'Set the password of the account FMS uses to reach its database.',
    'FMS connects to the DFMS database as "digilog" with this password. It is kept in ' +
    ExpandConstant('{commonappdata}\DigiLog\config\digilog.env') + ', which only Administrators ' +
    'and the FMS service can read, so FMS can start on its own. It must differ from the ' +
    'database administrator password.' + #13#10 +
    'At least 8 characters with an upper-case letter, a lower-case letter, a number and a ' +
    'special character; no spaces.');
  DbAppPage.Add('Password:', True);
  DbAppPage.Add('Confirm password:', True);

  { The seed does NOT force a change at first login (forcePasswordChange=false):
    the person installing chose this password. The old text promised a forced
    change that never happened. }
  AdminPage := CreateInputQueryPage(DbAppPage.ID,
    'Administrator password',
    'Set the password for the built-in ''superadmin'' account.',
    'You will sign in to FMS as superadmin with this password. Keep it safe: it is ' +
    'the only account on a new system. At least 8 characters, with an upper-case ' +
    'letter, a lower-case letter, a number and a special character.');
  AdminPage.Add('Password:', True);          { True = password (masked) }
  AdminPage.Add('Confirm password:', True);

  ServerPage := CreateInputQueryPage(AdminPage.ID,
    'Server name',
    'How will other computers and tablets reach FMS?',
    'They reach FMS at this computer''s IP address. If they will also use a NAME from your ' +
    'company network (for example fms.company.local), type it here; several names: separate ' +
    'them with commas. The FMS certificate covers these names, and a certificate from IT must ' +
    'name one of them or the IP address.' + #13#10 +
    'Type only the name: no https:// and no port. Leave empty to use the IP address only.');
  ServerPage.Add('Server name(s) (optional):', False);

  CertKindPage := CreateInputOptionPage(ServerPage.ID,
    'HTTPS certificate',
    'Which certificate should FMS use for its secure (HTTPS) connections?',
    'Choose the format of the file(s) your IT department gave you. If they gave you nothing, ' +
    'keep the FMS''s own certificate: the tablets trust it through the file the Start menu ' +
    'shortcut "Install tablet certificate" opens.' + #13#10 +
    'A certificate from IT is checked and switched to at the end of the installation; Setup then ' +
    'names the root file the tablets need (not that shortcut''s). If it cannot be used, Setup says ' +
    'why and FMS keeps its own. Change it any time: Start menu > FMS > Change SSL certificate.',
    True, False);
  CertKindPage.Add('The FMS''s own certificate (nothing from IT)');
  CertKindPage.Add('One .pfx or .p12 file (certificate and private key together, with a password)');
  CertKindPage.Add('A certificate file (.crt, .cer, .pem or .der) and its private key file (.key)');
  CertKindPage.Add('A .p7b or .p7c chain file and its private key file (.key)');
  CertKindPage.SelectedValueIndex := 0;

  PfxPage := CreateInputFilePage(CertKindPage.ID,
    'Certificate from IT: .pfx / .p12',
    'Choose the file IT gave you.',
    'The intermediate and root certificates are usually inside the .pfx. Give them separately ' +
    'only if IT sent them as extra files.');
  PfxPage.Add('Certificate file (.pfx or .p12):', 'Certificate with key (*.pfx;*.p12)|*.pfx;*.p12|All files|*.*', '.pfx');
  PfxPage.Add('Intermediate certificate(s) (optional):', CertFileFilter, '.cer');
  PfxPage.Add('Company root certificate (optional):', CertFileFilter, '.cer');

  PemPage := CreateInputFilePage(PfxPage.ID,
    'Certificate from IT: certificate + private key',
    'Choose the files IT gave you.',
    'The private key file belongs to the certificate (it usually ends in .key). Leave it empty only ' +
    'if the certificate file holds the key too. Give the intermediate and root certificates if IT ' +
    'sent them as separate files.');
  PemPage.Add('Certificate file (.crt, .cer, .pem or .der):', CertFileFilter, '.crt');
  PemPage.Add('Private key file (.key):', KeyFileFilter, '.key');
  PemPage.Add('Intermediate certificate(s) (optional):', CertFileFilter, '.cer');
  PemPage.Add('Company root certificate (optional):', CertFileFilter, '.cer');

  P7bPage := CreateInputFilePage(PemPage.ID,
    'Certificate from IT: .p7b / .p7c chain + private key',
    'Choose the files IT gave you.',
    'A .p7b holds certificates only: its private key is always a separate file (it usually ends ' +
    'in .key). Give the root certificate if it is not inside the .p7b.');
  P7bPage.Add('Certificate chain file (.p7b or .p7c):', 'Certificate chain (*.p7b;*.p7c)|*.p7b;*.p7c|All files|*.*', '.p7b');
  P7bPage.Add('Private key file (.key):', KeyFileFilter, '.key');
  P7bPage.Add('Company root certificate (optional):', CertFileFilter, '.cer');

  CertPasswordPage := CreateInputQueryPage(P7bPage.ID,
    'Certificate password',
    'Type the password of the certificate file or of its private key.',
    'A .pfx / .p12 file always has a password; a .key file may have one. Leave empty if there is ' +
    'none. It is used once, to open the file, and is not stored anywhere.');
  CertPasswordPage.Add('Password:', True);
end;

{ Skip the password pages on upgrade: the superadmin already exists and its
  password is never touched (the seed upsert preserves it), and the database and
  its accounts are kept as they are (upgrade.ps1 reads digilog.env). The server
  name and certificate pages too: an installed server changes them from the Start
  menu (Edit / Apply server addresses, Change SSL certificate). On a fresh install
  only the file page of the chosen certificate format is shown. }
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := False;
  if IsUpgradeFlag then
    Result := (PageID = AdminPage.ID) or (PageID = DbAdminPage.ID) or (PageID = DbAppPage.ID) or
              (PageID = ServerPage.ID) or (PageID = CertKindPage.ID) or (PageID = PfxPage.ID) or
              (PageID = PemPage.ID) or (PageID = P7bPage.ID) or (PageID = CertPasswordPage.ID)
  else if PageID = PfxPage.ID then Result := CertKindPage.SelectedValueIndex <> 1
  else if PageID = PemPage.ID then Result := CertKindPage.SelectedValueIndex <> 2
  else if PageID = P7bPage.ID then Result := CertKindPage.SelectedValueIndex <> 3
  else if PageID = CertPasswordPage.ID then Result := CertKindPage.SelectedValueIndex = 0;
end;

{ The server name field, as install.ps1 -ServerNames gets it (setup-rules.iss). }
function ServerNamesParam: String;
begin
  Result := JoinServerNames(ServerPage.Values[0]);
end;

{ A file box of a certificate page: '' = acceptable. Required = must be filled. }
function CertFileProblem(const Path, What: String; Required: Boolean): String;
begin
  Result := '';
  if Trim(Path) = '' then
  begin
    if Required then Result := 'Choose the ' + What + '.';
  end
  else if not FileExists(Trim(Path)) then
    Result := 'The ' + What + ' was not found: ' + Trim(Path);
end;

{ ' -Name "path"', or '' for an empty box. }
function CertParam(const Name, Path: String): String;
begin
  Result := '';
  if Trim(Path) <> '' then Result := ' -' + Name + ' "' + Trim(Path) + '"';
end;

{ The certificate chosen in Setup, as install.ps1 parameters ('' = the FMS's own). }
function CertParams: String;
begin
  Result := '';
  case CertKindPage.SelectedValueIndex of
    1: Result := CertParam('CertPfx', PfxPage.Values[0]) + CertParam('CertChainFile', PfxPage.Values[1]) +
                 CertParam('CertRootCa', PfxPage.Values[2]);
    2: Result := CertParam('CertFile', PemPage.Values[0]) + CertParam('CertKeyFile', PemPage.Values[1]) +
                 CertParam('CertChainFile', PemPage.Values[2]) + CertParam('CertRootCa', PemPage.Values[3]);
    3: Result := CertParam('CertFile', P7bPage.Values[0]) + CertParam('CertKeyFile', P7bPage.Values[1]) +
                 CertParam('CertRootCa', P7bPage.Values[2]);
  end;
end;

{ The database administrator's name: a PostgreSQL role name that needs no quoting
  (install.ps1 / provision-db.ps1 apply the same rule). }
function DbNameProblem(const N: String): String;
var
  I: Integer;
  C: Char;
begin
  Result := '';
  if (Length(N) < 1) or (Length(N) > 63) then
  begin
    Result := 'must be 1 to 63 characters long';
    Exit;
  end;
  for I := 1 to Length(N) do
  begin
    C := N[I];
    if not (((C >= 'a') and (C <= 'z')) or (C = '_') or ((I > 1) and (C >= '0') and (C <= '9'))) then
    begin
      Result := 'may use only lower-case letters (a-z), digits and _, and must start with a letter or _';
      Exit;
    end;
  end;
  if N = 'digilog' then
    Result := 'cannot be digilog: that is the account FMS itself uses'
  else if (N = 'public') or (Copy(N, 1, 3) = 'pg_') then
    Result := 'cannot be public or start with pg_ (reserved by PostgreSQL)';
end;

{ A database password crosses a password file, psql and a connection URL:
  printable ASCII only, no spaces (install.ps1 / provision-db.ps1: same rule). }
function DbPasswordCharsProblem(const Pw: String): String;
var
  I: Integer;
begin
  Result := '';
  if Length(Pw) > 100 then
  begin
    Result := 'at most 100 characters';
    Exit;
  end;
  for I := 1 to Length(Pw) do
    if (Ord(Pw[I]) < 33) or (Ord(Pw[I]) > 126) then
    begin
      Result := 'only letters, digits and keyboard symbols (no spaces, no accented letters)';
      Exit;
    end;
end;

{ The administrator name as typed, without surrounding spaces; 'postgres' when
  the page was never shown (a silent install). }
function DbSuperUserName: String;
begin
  Result := Trim(DbAdminPage.Values[0]);
  if Result = '' then Result := 'postgres';
end;

{ Same rules as the shipped password policy (8+ chars, upper, lower, number,
  special), so the first password is not one the app itself would refuse. }
function PasswordProblem(const Pw: string): string;
var
  I: Integer;
  C: Char;
  HasUpper, HasLower, HasDigit, HasSpecial: Boolean;
begin
  Result := '';
  HasUpper := False; HasLower := False; HasDigit := False; HasSpecial := False;
  for I := 1 to Length(Pw) do
  begin
    C := Pw[I];
    if (C >= 'A') and (C <= 'Z') then HasUpper := True
    else if (C >= 'a') and (C <= 'z') then HasLower := True
    else if (C >= '0') and (C <= '9') then HasDigit := True
    else if C <> ' ' then HasSpecial := True;
  end;
  if Length(Pw) < 8 then Result := 'at least 8 characters'
  else if not HasUpper then Result := 'an upper-case letter'
  else if not HasLower then Result := 'a lower-case letter'
  else if not HasDigit then Result := 'a number'
  else if not HasSpecial then Result := 'a special character';
end;

{ True when Pw is acceptable as a database password and matches Confirm;
  otherwise says why (What = 'database administrator password', ...). }
function DbPasswordOk(const What, Pw, Confirm: String): Boolean;
var
  Problem: String;
begin
  Result := False;
  Problem := DbPasswordCharsProblem(Pw);
  if Problem <> '' then
  begin
    MsgBox('The ' + What + ' may use ' + Problem + '.', mbError, MB_OK);
    Exit;
  end;
  Problem := PasswordProblem(Pw);
  if Problem <> '' then
  begin
    MsgBox('The ' + What + ' needs ' + Problem + '.', mbError, MB_OK);
    Exit;
  end;
  if Pw <> Confirm then
  begin
    MsgBox('The two ' + What + 's do not match.', mbError, MB_OK);
    Exit;
  end;
  Result := True;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: string;
begin
  Result := True;
  if (not IsUpgradeFlag) and (CurPageID = DbAdminPage.ID) then
  begin
    Problem := DbNameProblem(Trim(DbAdminPage.Values[0]));
    if Problem <> '' then
    begin
      MsgBox('The database administrator name ' + Problem + '.', mbError, MB_OK);
      Result := False;
    end
    else
      Result := DbPasswordOk('database administrator password', DbAdminPage.Values[1], DbAdminPage.Values[2]);
  end;
  if (not IsUpgradeFlag) and (CurPageID = DbAppPage.ID) then
  begin
    Result := DbPasswordOk('FMS database account password', DbAppPage.Values[0], DbAppPage.Values[1]);
    if Result and (DbAppPage.Values[0] = DbAdminPage.Values[1]) then
    begin
      MsgBox('The FMS database account password must differ from the database administrator ' +
             'password: it is kept in a file on this computer, the administrator password is not.',
             mbError, MB_OK);
      Result := False;
    end;
  end;
  if (not IsUpgradeFlag) and (CurPageID = AdminPage.ID) then
  begin
    Problem := PasswordProblem(AdminPage.Values[0]);
    if Problem <> '' then
    begin
      MsgBox('The password needs ' + Problem + '.', mbError, MB_OK);
      Result := False;
    end
    else if AdminPage.Values[0] <> AdminPage.Values[1] then
    begin
      MsgBox('The two passwords do not match.', mbError, MB_OK);
      Result := False;
    end;
  end;
  if (not IsUpgradeFlag) and (CurPageID = ServerPage.ID) then
  begin
    Problem := ServerNamesProblem(ServerPage.Values[0]);
    if Problem <> '' then
    begin
      MsgBox('The server name ' + Problem + '.', mbError, MB_OK);
      Result := False;
    end;
  end;
  Problem := '';
  if (not IsUpgradeFlag) and (CurPageID = PfxPage.ID) then
  begin
    Problem := CertFileProblem(PfxPage.Values[0], '.pfx / .p12 file', True);
    if Problem = '' then Problem := CertFileProblem(PfxPage.Values[1], 'intermediate certificate file', False);
    if Problem = '' then Problem := CertFileProblem(PfxPage.Values[2], 'root certificate file', False);
  end;
  if (not IsUpgradeFlag) and (CurPageID = PemPage.ID) then
  begin
    Problem := CertFileProblem(PemPage.Values[0], 'certificate file', True);
    { An empty key box is right only for a PEM file that holds the key too; any
      .cer / .der never does. Said here, not as a WARN at the end of the install. }
    if (Problem = '') and (Trim(PemPage.Values[1]) = '') and not FileHoldsPrivateKey(Trim(PemPage.Values[0])) then
      Problem := 'The certificate file holds no private key. Choose the private key file (.key) that belongs to it.';
    if Problem = '' then Problem := CertFileProblem(PemPage.Values[1], 'private key file', False);
    if Problem = '' then Problem := CertFileProblem(PemPage.Values[2], 'intermediate certificate file', False);
    if Problem = '' then Problem := CertFileProblem(PemPage.Values[3], 'root certificate file', False);
  end;
  if (not IsUpgradeFlag) and (CurPageID = P7bPage.ID) then
  begin
    Problem := CertFileProblem(P7bPage.Values[0], '.p7b / .p7c file', True);
    if Problem = '' then Problem := CertFileProblem(P7bPage.Values[1], 'private key file (a .p7b never holds the key)', True);
    if Problem = '' then Problem := CertFileProblem(P7bPage.Values[2], 'root certificate file', False);
  end;
  if Problem <> '' then
  begin
    MsgBox(Problem, mbError, MB_OK);
    Result := False;
  end;
end;

{ Ready-page lines of the server name and certificate pages. }
function ServerNamesMemo: String;
var
  Names: String;
begin
  Result := '';
  Names := ServerNamesParam;
  StringChangeEx(Names, ',', ', ', True);
  if Names <> '' then Result := ', and ' + Names;
end;

{ One line per chosen file, its NAME only: a full path runs off the Ready page. }
function CertFileMemo(const Indent, NewLine, What, Path: String): String;
begin
  Result := '';
  if Trim(Path) <> '' then Result := NewLine + Indent + What + ': ' + ExtractFileName(Trim(Path));
end;

function CertMemo(const Space, NewLine: String): String;
begin
  Result := Space;
  case CertKindPage.SelectedValueIndex of
    1: Result := Result + 'From IT, a .pfx / .p12 file:' +
                 CertFileMemo(Space + Space, NewLine, 'Certificate and key', PfxPage.Values[0]) +
                 CertFileMemo(Space + Space, NewLine, 'Intermediate', PfxPage.Values[1]) +
                 CertFileMemo(Space + Space, NewLine, 'Root', PfxPage.Values[2]);
    2: Result := Result + 'From IT, a certificate and its private key:' +
                 CertFileMemo(Space + Space, NewLine, 'Certificate', PemPage.Values[0]) +
                 CertFileMemo(Space + Space, NewLine, 'Private key', PemPage.Values[1]) +
                 CertFileMemo(Space + Space, NewLine, 'Intermediate', PemPage.Values[2]) +
                 CertFileMemo(Space + Space, NewLine, 'Root', PemPage.Values[3]);
    3: Result := Result + 'From IT, a .p7b / .p7c chain and its private key:' +
                 CertFileMemo(Space + Space, NewLine, 'Chain', P7bPage.Values[0]) +
                 CertFileMemo(Space + Space, NewLine, 'Private key', P7bPage.Values[1]) +
                 CertFileMemo(Space + Space, NewLine, 'Root', P7bPage.Values[2]);
  else
    Result := Result + 'The FMS''s own certificate';
  end;
  if CertKindPage.SelectedValueIndex > 0 then
    Result := Result + NewLine + Space + 'Checked and switched to at the end. If it cannot be used,' +
              NewLine + Space + 'Setup says why and FMS keeps its own certificate.';
end;

{ The "Ready to Install" page: what this run will do, passwords never shown. }
function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo,
  MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := MemoDirInfo + NewLine + NewLine;
  if IsUpgradeFlag then
    Result := Result + 'Upgrade:' + NewLine + Space +
              'The database, its accounts, the users and every setting are kept.' + NewLine +
              Space + 'A backup of the database is taken before it is changed.'
  else
    Result := Result + 'Database:' + NewLine +
              Space + 'New database server (PostgreSQL) with the database DFMS ("dfms")' + NewLine +
              Space + 'Administrator: ' + DbSuperUserName + ' (password you chose, not stored)' + NewLine +
              Space + 'FMS account: digilog (password you chose, kept for the FMS service)' + NewLine +
              Space + 'FMS sign-in: superadmin (password you chose)' + NewLine + NewLine +
              'Server address:' + NewLine +
              Space + 'This computer''s IP address' + ServerNamesMemo + NewLine + NewLine +
              'HTTPS certificate:' + NewLine + CertMemo(Space, NewLine);
  if MemoTasksInfo <> '' then
    Result := Result + NewLine + NewLine + MemoTasksInfo;
end;

{ Is the VC++ 2015-2022 x64 runtime missing or too old?
  Gate = HKLM64\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64. We require
  >= 14.30 (VS2022 toolset, which built the bundled PostgreSQL 18): vcruntime140_1.dll
  only appeared in 14.20, so an ancient 14.0 runtime would satisfy a bare "Installed=1"
  check and still leave postgres.exe unable to load. Any read failure => assume needed;
  re-running the redist when it is already current is cheap and idempotent. }
function VCRedistNeeded: Boolean;
var
  Installed, Major, Minor: Cardinal;
  Key: String;
begin
  Result := True;
  Key := 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  if not RegQueryDWordValue(HKLM64, Key, 'Installed', Installed) then Exit;
  if Installed <> 1 then Exit;
  if not RegQueryDWordValue(HKLM64, Key, 'Major', Major) then Exit;
  if not RegQueryDWordValue(HKLM64, Key, 'Minor', Minor) then Exit;
  if (Major > 14) or ((Major = 14) and (Minor >= 30)) then
    Result := False;
end;

{ Runs BEFORE the [Files] copy. Three jobs, in order:
  (0) refuse to "upgrade" a first install that never finished its database,
  (1) ensure the VC++ runtime the bundled PostgreSQL needs is present, and
  (2) on upgrade, stop the API service so its running
  node.exe + WinSW service exe are unlocked and can be overwritten. The DB service
  is deliberately LEFT RUNNING: pgsql is copied onlyifdoesntexist (so postgres.exe
  is never overwritten and never locks the copy), and upgrade.ps1 needs the DB up
  to take a pre-upgrade pg_dump backup. `net stop` blocks until the service stops. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';

  { 0a. INF-01(c) (security assessment 2026-12-10): a kept digilog.env makes this an
        UPGRADE only when Windows has a record that FMS was installed here
        (FmsInstallRecorded). Every Windows user may create
        C:\ProgramData\DigiLog\config\digilog.env before FMS is installed; the upgrade
        would use its secrets and database address and register the db\ folder beside
        it as the DigiLogDB service, which runs as SYSTEM. Refused before anything is
        copied; upgrade.ps1 checks the same again. }
  if IsUpgradeFlag and not FmsInstallRecorded then
  begin
    Result := 'The folder ' + SetupDataRoot + ' holds FMS settings, but Windows has no record ' +
              'that FMS was ever installed on this computer.' + #13#10#13#10 +
              'FMS does not use settings it did not write: anyone who can sign in to this ' +
              'computer could have put them there.' + #13#10#13#10 +
              'If FMS was never installed here, delete the folder ' + SetupDataRoot +
              ' and run Setup again. If it was, delete nothing and contact Controlytics support.';
    Exit;
  end;

  { 0. A first install that stopped before its database was complete leaves
       digilog.env behind, so this run would be taken as an UPGRADE: upgrade.ps1
       would either stop ("no initialised DB cluster") or seed the unfinished
       database with a random superadmin password nobody knows. Refuse instead. }
  if IsUpgradeFlag and FileExists(IncompleteFirstInstallMarker) then
  begin
    Result := 'An earlier FMS installation on this computer stopped before its database was set up, ' +
              'so it cannot be upgraded or repaired.' + #13#10#13#10 +
              'Its record is in ' + ExpandConstant('{commonappdata}\DigiLog\logs') + ' (install-*.log). ' +
              'Copy that file somewhere safe. Then uninstall FMS, delete the folder ' +
              ExpandConstant('{commonappdata}\DigiLog') + ' and run Setup again.' + #13#10#13#10 +
              'If FMS has been used on this computer, delete nothing and contact Controlytics support.';
    Exit;
  end;

  { 1. VC++ runtime BEFORE anything else, on fresh install AND upgrade.
       Not gated on IsUpgrade: upgrade.ps1 step 4 shells out to pg_dump.exe, which
       has the same dependency, and the redist is idempotent.
       Ordering matters for diagnosis - install.ps1 step 1b calls pgsql\bin\openssl.exe
       to generate the HTTPS certs, so a missing CRT surfaces as a confusing
       certificate failure long before initdb ever runs. }
  if VCRedistNeeded then
  begin
    ExtractTemporaryFile('VC_redist.x64.exe');
    if not Exec(ExpandConstant('{tmp}\VC_redist.x64.exe'), '/install /quiet /norestart', '',
                SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    begin
      Result := 'Could not start the Microsoft Visual C++ Redistributable installer.';
      Exit;
    end;
    { 0 = installed, 1638 = a newer runtime is already present (success for us),
      3010 = installed but a reboot is pending. Anything else is fatal: continuing
      would fail inside install.ps1 with a far less obvious message. }
    if ResultCode = 3010 then
      NeedsRestart := True
    else if (ResultCode <> 0) and (ResultCode <> 1638) then
    begin
      Result := 'The Microsoft Visual C++ Redistributable failed to install (code ' +
                IntToStr(ResultCode) + ').' + #13#10 +
                'The FMS database (bundled PostgreSQL) requires it. Install VC_redist.x64.exe ' +
                'manually, then run this installer again.';
      Exit;
    end;
  end;

  { 2. On upgrade, free the running API so [Files] can overwrite it. }
  if IsUpgradeFlag then
  begin
    Exec('net.exe', 'stop DigiLogAPI', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(2000);  { give Windows a moment to release the exe file handles }
  end;
end;

{ After the files are copied: write the browser shortcut target, then run the
  install or upgrade orchestrator (run-setup-script.iss: logged, exit code checked).
  -ExecutionPolicy Bypass (added there) is required because the bundled scripts are
  unsigned; Setup already runs elevated and the scripts sit read-only in the
  program folder. }
procedure CurStepChanged(CurStep: TSetupStep);
var
  UrlPath, Title, Params: string;
begin
  if CurStep = ssPostInstall then
  begin
    UrlPath := ExpandConstant('{app}\DigiLog.url');
    { Only when missing: apply-addresses.ps1 keeps it on the port from
      digilog-addresses.ini, and rewriting it here on every upgrade would
      point it back at 3000 after the port was changed. }
    if not FileExists(UrlPath) then
      SaveStringToFile(UrlPath, '[InternetShortcut]' + #13#10 + 'URL=https://localhost:3000' + #13#10, False);

    if IsUpgradeFlag then
    begin
      { UPGRADE: pre-upgrade DB backup, forward-only migrate deploy, reseed, restart
        API. Preserves all data + secrets in C:\ProgramData\DigiLog. }
      Title := 'The FMS {#AppVersion} upgrade';
      if not RunSetupScript(Title, ExpandConstant('{app}\scripts\upgrade.ps1'),
               '-InstallDir "' + ExpandConstant('{app}') + '" -Version "{#AppVersion}"', 'upgrade',
               'Backing up and upgrading the FMS database (this can take a minute)...', '') then
        ReportSetupScriptFailure(Title,
          'The upgrade backs up the database (pre-upgrade-*.sql in the backups folder, ' +
          ExpandConstant('{commonappdata}\DigiLog\backups') + ', or the folder BACKUP_DIR names in digilog.env) ' +
          'before it changes anything, and stops before any change if that backup ' +
          'fails. A ROLLBACK line above names the backup to restore if the database was changed. ' +
          'Send the log file below to Controlytics support before using FMS again.');
    end
    else
    begin
      { FRESH install: generate secrets, provision Postgres, register services,
        health check. The password goes in an environment variable, never on the
        command line (run-setup-script.iss). }
      Title := 'The FMS {#AppVersion} installation';
      { The two database passwords: environment only, cleared after the run. }
      AddSetupScriptSecret('FMS_SETUP_DB_SUPER_PASSWORD', DbAdminPage.Values[1]);
      AddSetupScriptSecret('FMS_SETUP_DB_APP_PASSWORD', DbAppPage.Values[0]);
      { The certificate's password, likewise; only with a certificate from IT. }
      if CertKindPage.SelectedValueIndex > 0 then
        AddSetupScriptSecret('FMS_SETUP_CERT_PASSWORD', CertPasswordPage.Values[0]);
      Params := '-InstallDir "' + ExpandConstant('{app}') + '" -DbSuperUser "' + DbSuperUserName + '"';
      if ServerNamesParam <> '' then Params := Params + ' -ServerNames "' + ServerNamesParam + '"';
      Params := Params + CertParams;
      if not RunSetupScript(Title, ExpandConstant('{app}\scripts\install.ps1'), Params, 'install',
               'Setting up the FMS database and services (this can take a minute)...',
               AdminPage.Values[0]) then
      begin
        if FileExists(IncompleteFirstInstallMarker) then
          ReportSetupScriptFailure(Title,
            'It stopped before the database was set up, so there is nothing to keep. Fix the cause ' +
            'shown above, copy the log file below somewhere safe, then uninstall FMS, delete the folder ' +
            ExpandConstant('{commonappdata}\DigiLog') + ' and run Setup again. Until that folder is ' +
            'deleted Setup refuses to run, because it would take this computer for an upgrade.')
        else if FileExists(ExpandConstant('{commonappdata}\DigiLog\config\digilog.env')) and
                FileExists(ExpandConstant('{commonappdata}\DigiLog\db\PG_VERSION')) then
          ReportSetupScriptFailure(Title,
            'The database is set up; a later step stopped (see above). Fix the cause and run this Setup ' +
            'again: it finishes the remaining steps (services, backup task, firewall, health check) ' +
            'and keeps the database and the superadmin password.')
        else
          ReportSetupScriptFailure(Title,
            'Nothing was set up yet. Fix the cause shown above and run Setup again.');
      end;
    end;
  end;
end;
