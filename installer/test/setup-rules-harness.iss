; Test harness for installer\setup-rules.iss (2026-12-04). Not shipped.
;
; Runs Setup's own input rules on every line of /In=<file> and writes the answers
; to /Out=<file>, then stops before any wizard page (InitializeSetup = False).
; installer\test\test-run-setup-script.ps1 compiles it, runs it, and holds the
; answers against install.ps1's rule (scripts\address-config.ps1).
;
; Input lines:   names<TAB><what the operator types>
;                key<TAB><path of a file>
;                record<TAB><a data root>
; Output lines:  names<TAB><input><TAB><problem or empty><TAB><joined names>
;                key<TAB><path><TAB>True|False
;                record<TAB><data root><TAB>True|False (FmsInstallRecordedFor)

#ifndef OutDir
  #define OutDir "Output"
#endif

[Setup]
AppName=FMS setup-rules harness
AppVersion=0.0.1
DefaultDirName={tmp}\fms-setup-rules-harness
CreateAppDir=no
Uninstallable=no
PrivilegesRequired=lowest
OutputDir={#OutDir}
OutputBaseFilename=setup-rules-harness

#include "..\setup-rules.iss"

[Code]
function BoolText(B: Boolean): String;
begin
  if B then Result := 'True' else Result := 'False';
end;

function InitializeSetup: Boolean;
var
  Lines, Answers: TArrayOfString;
  I, Tab: Integer;
  Kind, Value: String;
begin
  Result := False;
  if not LoadStringsFromFile(ExpandConstant('{param:In|}'), Lines) then
  begin
    Log('harness: no input file');
    Exit;
  end;
  SetArrayLength(Answers, GetArrayLength(Lines));
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    Tab := Pos(#9, Lines[I]);
    Kind := Copy(Lines[I], 1, Tab - 1);
    Value := Copy(Lines[I], Tab + 1, Length(Lines[I]));
    if Kind = 'names' then
      Answers[I] := 'names' + #9 + Value + #9 + ServerNamesProblem(Value) + #9 + JoinServerNames(Value)
    else if Kind = 'key' then
      Answers[I] := 'key' + #9 + Value + #9 + BoolText(FileHoldsPrivateKey(Value))
    else if Kind = 'record' then
      Answers[I] := 'record' + #9 + Value + #9 + BoolText(FmsInstallRecordedFor(Value))
    else
      Answers[I] := 'unknown' + #9 + Lines[I];
  end;
  SaveStringsToFile(ExpandConstant('{param:Out|}'), Answers, False);
end;
