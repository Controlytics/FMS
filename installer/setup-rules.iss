[Code]
{ FMS Setup - the input rules of the wizard pages that have a rule of their own.

  Included by DigiLog.iss, and by installer\test\setup-rules-harness.iss, which
  runs a shared list of names through these functions AND through install.ps1's
  rule (scripts\address-config.ps1 Get-DigilogServerNameProblem):
  installer\test\test-run-setup-script.ps1. Every name accepted here must be
  accepted there too, or install.ps1 would stop with FATAL after the operator
  finished every page. Pure functions only: no wizard page is touched here.
  The Code section header comes FIRST and this note is a Pascal comment: DigiLog.iss
  includes the file right after run-setup-script.iss, still inside that file's Code
  section, where a ";" line is not a comment. }

{ One server name or IPv4 address, lower-case, made only of letters, digits, '.'
  and '-' (ServerNamesProblem checks the characters first). The rule of
  address-config.ps1 Test-DigilogHost, never looser: no IPv6, a total of at most
  253, and an IPv4 part of three digits never starts with 0 ('010' is refused
  there). '' = acceptable. }
function HostProblem(const H: String): String;
var
  I, SegLen, MaxSegLen, SegVal, MaxSegVal, Dots: Integer;
  C: Char;
  AllDigits, Bad, LeadingZero: Boolean;
begin
  Result := '';
  if (H = 'localhost') or (Copy(H, 1, 4) = '127.') then
  begin
    Result := '"' + H + '" is this computer itself, which is always covered: type the name other computers use';
    Exit;
  end;
  if Length(H) > 253 then
  begin
    Result := '"' + H + '" is too long';
    Exit;
  end;
  AllDigits := True;
  LeadingZero := False;
  Dots := 0; SegLen := 0; MaxSegLen := 0; SegVal := 0; MaxSegVal := 0;
  for I := 1 to Length(H) + 1 do
  begin
    if I <= Length(H) then C := H[I] else C := '.';
    if C = '.' then
    begin
      { Two tests, not one: H[I - 1] does not exist when the name starts with '.'. }
      Bad := (SegLen = 0) or (SegLen > 63);
      if not Bad then Bad := (H[I - 1] = '-') or (H[I - SegLen] = '-');
      if Bad then
      begin
        Result := '"' + H + '" is not a valid name (each part between dots: 1 to 63 letters, digits ' +
                  'or -, not starting or ending with -)';
        Exit;
      end;
      if (SegLen = 3) and (H[I - 3] = '0') then LeadingZero := True;
      if SegLen > MaxSegLen then MaxSegLen := SegLen;
      if SegVal > MaxSegVal then MaxSegVal := SegVal;
      if I <= Length(H) then Dots := Dots + 1;
      SegLen := 0; SegVal := 0;
    end
    else
    begin
      SegLen := SegLen + 1;
      if (C >= '0') and (C <= '9') then
      begin
        if SegLen <= 3 then SegVal := SegVal * 10 + (Ord(C) - Ord('0'));
      end
      else
        AllDigits := False;
    end;
  end;
  if AllDigits and ((Dots <> 3) or (MaxSegLen > 3) or (MaxSegVal > 255) or LeadingZero) then
    Result := '"' + H + '" is not a valid IP address';
end;

{ Setup's "Server name(s)" field: names separated by commas, semicolons or spaces.
  '' = acceptable (an empty field is fine). }
function ServerNamesProblem(const Raw: String): String;
var
  I: Integer;
  C: Char;
  S, Name: String;
begin
  Result := '';
  S := Lowercase(Raw) + ',';
  Name := '';
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if (C = ',') or (C = ';') or (C = ' ') or (C = #9) then
    begin
      if Name <> '' then
      begin
        Result := HostProblem(Name);
        if Result <> '' then Exit;
      end;
      Name := '';
    end
    else if ((C >= 'a') and (C <= 'z')) or ((C >= '0') and (C <= '9')) or (C = '.') or (C = '-') then
      Name := Name + C
    else
    begin
      Result := 'may use only letters, digits, dots and hyphens. Type only the name, e.g. ' +
                'fms.company.local: no https://, no port, no *';
      Exit;
    end;
  end;
end;

{ The field as install.ps1 -ServerNames gets it: the names, lower-case, joined by
  commas ('' for an empty field). Only called on a field ServerNamesProblem passed. }
function JoinServerNames(const Raw: String): String;
var
  I: Integer;
  C: Char;
  S, Name: String;
begin
  Result := '';
  S := Lowercase(Raw) + ',';
  Name := '';
  for I := 1 to Length(S) do
  begin
    C := S[I];
    if (C = ',') or (C = ';') or (C = ' ') or (C = #9) then
    begin
      if Name <> '' then
      begin
        if Result <> '' then Result := Result + ',';
        Result := Result + Name;
      end;
      Name := '';
    end
    else
      Name := Name + C;
  end;
end;

{ True when the file holds a PEM private key (a .crt / .pem bundle with its key).
  A .cer / .der / .p7b never does, so its key must be chosen separately. }
function FileHoldsPrivateKey(const Path: String): Boolean;
var
  S: AnsiString;
begin
  Result := False;
  if LoadStringFromFile(Path, S) then
    Result := Pos('PRIVATE KEY-----', S) > 0;
end;

{ INF-01(c) (security assessment 2026-12-10): does Windows record that FMS was
  installed with DataRoot? Setup's PrepareToInstall takes a kept digilog.env for an
  UPGRADE only when it does: every Windows user may create that file before FMS is
  installed. Both keys are under HKLM, which only an Administrator can write:
    - FMS's install record, HKLM64\SOFTWARE\Controlytics\FMS, value DataRoot (written
      by install.ps1 when a first install completes, and by upgrade.ps1);
    - Setup's own uninstall entry (AppId + '_is1'), for an install made before that
      record existed.
  Reads the registry, so not pure like the rules above, but it touches no page.
  scripts\secure-paths.ps1 Test-DigilogInstallRecord is the same rule for the scripts;
  installer\test\test-run-setup-script.ps1 holds the two against each other. }
function FmsInstallRecordedFor(const DataRoot: String): Boolean;
var
  Recorded: String;
begin
  Result := RegKeyExists(HKLM64, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8F3B2C71-1A4D-4E9A-9C2B-DIGILOG000001}_is1') or
            RegKeyExists(HKLM32, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{8F3B2C71-1A4D-4E9A-9C2B-DIGILOG000001}_is1');
  if Result then Exit;
  if RegQueryStringValue(HKLM64, 'SOFTWARE\Controlytics\FMS', 'DataRoot', Recorded) then
    Result := CompareText(RemoveBackslashUnlessRoot(Recorded), RemoveBackslashUnlessRoot(DataRoot)) = 0;
end;
