# Creates protected Office files with LibreOffice, and later checks whether
# LibreOffice opens the unlocked copies. Run with LibreOffice's own python:
#
#   python.exe lo_fixtures.py make  <folder>
#   python.exe lo_fixtures.py check <folder>
#
# LibreOffice runs headless on a throwaway profile inside <folder>, reached
# through a named pipe (no network port), so a running LibreOffice and the
# user's own profile are left alone.
import json
import os
import subprocess
import sys
import time

import uno
from com.sun.star.beans import NamedValue, PropertyValue

SOFFICE = r"C:\Program Files\LibreOffice\program\soffice.exe"
PIPE = "fu_lo_fixture_pipe"
OPEN_PW = "Open-Pw_1 ż"
TEXT = "Real file text 12345"


def prop(name, value):
    p = PropertyValue()
    p.Name = name
    p.Value = value
    return p


def url(path):
    return uno.systemPathToFileUrl(os.path.abspath(path))


def start(folder):
    profile = url(os.path.join(folder, "lo-profile"))
    process = subprocess.Popen(
        [
            SOFFICE,
            "--headless",
            "--invisible",
            "--norestore",
            "--nologo",
            "--nodefault",
            "--nolockcheck",
            "-env:UserInstallation=" + profile,
            "--accept=pipe,name=" + PIPE + ";urp;",
        ]
    )
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext(
        "com.sun.star.bridge.UnoUrlResolver", local
    )
    last = None
    for _ in range(240):
        try:
            ctx = resolver.resolve("uno:pipe,name=" + PIPE + ";urp;StarOffice.ComponentContext")
            desktop = ctx.ServiceManager.createInstanceWithContext(
                "com.sun.star.frame.Desktop", ctx
            )
            return process, desktop
        except Exception as error:  # not listening yet
            last = error
            time.sleep(0.5)
    process.kill()
    raise RuntimeError("LibreOffice did not start: %s" % last)


def stop(process, desktop):
    try:
        desktop.terminate()
    except Exception:
        pass
    try:
        process.wait(timeout=30)
    except Exception:
        process.kill()


def new(desktop, kind):
    return desktop.loadComponentFromURL("private:factory/" + kind, "_blank", 0, (prop("Hidden", True),))


def store(doc, folder, name, filter_name, password=None, made=None, note=""):
    props = [prop("FilterName", filter_name)]
    if password is not None:
        props.append(prop("Password", password))
        if "2007 XML" in filter_name:
            # The modern formats take their password this way.
            named = NamedValue()
            named.Name = "OOXPassword"
            named.Value = password
            kind = NamedValue()
            kind.Name = "CryptoType"
            kind.Value = "Standard"
            props.append(
                prop("EncryptionData", uno.Any("[]com.sun.star.beans.NamedValue", (named, kind)))
            )
    path = os.path.join(folder, name)
    try:
        uno.invoke(doc, "storeToURL", (url(path), tuple(props)))
        made.append({"name": name, "password": password, "note": note})
    except Exception as error:
        made.append({"name": name, "password": password, "note": note, "error": str(error)[:200]})


def make(folder):
    os.makedirs(folder, exist_ok=True)
    process, desktop = start(folder)
    made = []
    try:
        # Word
        doc = new(desktop, "swriter")
        doc.Text.setString(TEXT)
        store(doc, folder, "open.docx", "MS Word 2007 XML", OPEN_PW, made, "password to open")
        store(doc, folder, "open.doc", "MS Word 97", OPEN_PW, made, "password to open, old format")
        store(doc, folder, "plain.docx", "MS Word 2007 XML", None, made, "not protected")
        settings = doc.createInstance("com.sun.star.document.Settings")
        settings.setPropertyValue("ProtectForm", True)
        store(doc, folder, "forms.docx", "MS Word 2007 XML", None, made, "editing restricted (forms)")
        store(doc, folder, "forms-open.docx", "MS Word 2007 XML", OPEN_PW, made, "both")
        doc.close(True)

        # Excel
        doc = new(desktop, "scalc")
        sheet = doc.Sheets.getByIndex(0)
        sheet.getCellByPosition(0, 0).setValue(4242)
        sheet.getCellByPosition(1, 0).setString(TEXT)
        store(doc, folder, "open.xlsx", "Calc MS Excel 2007 XML", OPEN_PW, made, "password to open")
        store(doc, folder, "open.xls", "MS Excel 97", OPEN_PW, made, "password to open, old format")
        sheet.protect("sheet-pw")
        doc.protect("book-pw")
        store(doc, folder, "sheet.xlsx", "Calc MS Excel 2007 XML", None, made, "sheet + workbook locked")
        store(doc, folder, "sheet-open.xlsx", "Calc MS Excel 2007 XML", OPEN_PW, made, "both")
        store(doc, folder, "sheet.xls", "MS Excel 97", None, made, "sheet locked, old format")
        doc.close(True)

        # PowerPoint
        doc = new(desktop, "simpress")
        page = doc.DrawPages.getByIndex(0)
        shape = doc.createInstance("com.sun.star.drawing.TextShape")
        page.add(shape)
        shape.setString(TEXT)
        store(doc, folder, "open.pptx", "Impress MS PowerPoint 2007 XML", OPEN_PW, made, "password to open")
        store(doc, folder, "open.ppt", "MS PowerPoint 97", OPEN_PW, made, "password to open, old format")
        doc.close(True)
    finally:
        stop(process, desktop)
    with open(os.path.join(folder, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump(made, handle, ensure_ascii=False, indent=1)
    for item in made:
        print(json.dumps(item, ensure_ascii=True))


def describe(desktop, path):
    """What LibreOffice sees when it opens a file with no password supplied."""
    try:
        doc = desktop.loadComponentFromURL(url(path), "_blank", 0, (prop("Hidden", True),))
    except Exception as error:
        return {"opens": False, "why": type(error).__name__}
    if doc is None:
        return {"opens": False, "why": "refused (asks for a password)"}
    info = {"opens": True}
    try:
        if doc.supportsService("com.sun.star.sheet.SpreadsheetDocument"):
            sheet = doc.Sheets.getByIndex(0)
            info["value"] = sheet.getCellByPosition(0, 0).getValue()
            info["text"] = sheet.getCellByPosition(1, 0).getString()
            info["sheetLocked"] = bool(sheet.isProtected())
            info["bookLocked"] = bool(doc.isProtected())
        elif doc.supportsService("com.sun.star.text.TextDocument"):
            info["text"] = doc.Text.getString()
            settings = doc.createInstance("com.sun.star.document.Settings")
            info["formsLocked"] = bool(settings.getPropertyValue("ProtectForm"))
        else:
            texts = []
            for p in range(doc.DrawPages.Count):
                page = doc.DrawPages.getByIndex(p)
                for s in range(page.Count):
                    item = page.getByIndex(s)
                    if hasattr(item, "getString") and item.getString():
                        texts.append(item.getString())
            info["text"] = " | ".join(texts)
    finally:
        doc.close(True)
    return info


def check(folder):
    process, desktop = start(folder)
    report = []
    try:
        with open(os.path.join(folder, "manifest.json"), encoding="utf-8") as handle:
            manifest = json.load(handle)
        for item in manifest:
            if "error" in item:
                report.append({"name": item["name"], "note": item["note"], "skipped": item["error"]})
                continue
            row = {"name": item["name"], "note": item["note"]}
            row["original"] = describe(desktop, os.path.join(folder, item["name"]))
            copy = os.path.join(folder, "out", item["name"])
            row["copy"] = describe(desktop, copy) if os.path.exists(copy) else None
            report.append(row)
    finally:
        stop(process, desktop)
    with open(os.path.join(folder, "report.json"), "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=1)
    for row in report:
        print(json.dumps(row, ensure_ascii=True))


if __name__ == "__main__":
    {"make": make, "check": check}[sys.argv[1]](sys.argv[2])
