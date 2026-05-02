from pathlib import Path
import textwrap

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docs" / "submission.md"
OUTPUT = ROOT / "Anand - Infrastructure - SRE Intern Assignment.pdf"


def paragraph(text, styles):
    if text.startswith("# "):
        return Paragraph(text[2:], styles["Title"])
    if text.startswith("## "):
        return Paragraph(text[3:], styles["Heading2"])
    if text.startswith("- "):
        return Paragraph(f"&bull; {text[2:]}", styles["BodyText"])
    if text.startswith("```") or not text.strip():
        return Spacer(1, 8)
    return Paragraph(text.replace("<", "&lt;").replace(">", "&gt;"), styles["BodyText"])


def main():
    styles = getSampleStyleSheet()
    doc = SimpleDocTemplate(str(OUTPUT), pagesize=A4, title="Anand - Infrastructure / SRE Intern Assignment")
    story = []
    in_code = False
    code_lines = []

    for raw_line in SOURCE.read_text(encoding="utf-8").splitlines():
        line = raw_line.rstrip()
        if line.startswith("```"):
            if in_code:
                story.append(Paragraph("<br/>".join(code_lines), styles["Code"]))
                story.append(Spacer(1, 8))
                code_lines = []
            in_code = not in_code
            continue
        if in_code:
            code_lines.append(line.replace(" ", "&nbsp;"))
            continue
        story.append(paragraph(line, styles))
        if line.strip():
            story.append(Spacer(1, 5))

    doc.build(story)
    print(OUTPUT)


if __name__ == "__main__":
    main()
