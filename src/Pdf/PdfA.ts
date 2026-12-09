/**
 * PDF/A-3b plumbing: XMP metadata, sRGB output intent, trailer ID and the
 * embedded invoice XML (`AFRelationship /Data`, listed in `/AF` and in the
 * `/Names /EmbeddedFiles` tree).
 *
 * Level 3b (not 3a): ZATCA's forum answer (topic 786, accepted answer, 2023-10-10)
 * says "There is no limitation on specific compliance level under PDF/A-3
 * standard, all are valid options". 3a would also need a tagged structure tree.
 */
import { sha256 } from "@noble/hashes/sha2.js"
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from "pdf-lib"

export interface PdfMeta {
  readonly title: string
  readonly author: string
  readonly subject: string
  /** Document instant (the invoice issue date and time). Used for creation and modification. */
  readonly date: Date
  readonly lang: string
}

export interface Attachment {
  /** ASCII-safe file name, e.g. `INV-2001.xml`. */
  readonly name: string
  readonly bytes: Uint8Array
  readonly description: string
}

const PRODUCER = "zatca-effect"

const xmlEscape = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!)

const iso = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, "Z")

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

const xmp = (meta: PdfMeta): string => {
  const when = iso(meta.date)
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
        xmlns:dc="http://purl.org/dc/elements/1.1/"
        xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
        xmlns:xmp="http://ns.adobe.com/xap/1.0/"
        xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <dc:format>application/pdf</dc:format>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(meta.title)}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${xmlEscape(meta.author)}</rdf:li></rdf:Seq></dc:creator>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEscape(meta.subject)}</rdf:li></rdf:Alt></dc:description>
      <pdf:Producer>${PRODUCER}</pdf:Producer>
      <xmp:CreatorTool>${PRODUCER}</xmp:CreatorTool>
      <xmp:CreateDate>${when}</xmp:CreateDate>
      <xmp:ModifyDate>${when}</xmp:ModifyDate>
      <xmp:MetadataDate>${when}</xmp:MetadataDate>
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`
}

/** Make `doc` a PDF/A-3b document carrying `attachment`, and serialize it. */
export const finalizePdfA = async (
  doc: PDFDocument,
  meta: PdfMeta,
  attachment: Attachment,
  icc: Uint8Array
): Promise<Uint8Array> => {
  const { context } = doc
  const catalog = doc.catalog

  // Info dictionary, kept equal to the XMP packet (PDF/A 6.6.2.3.1).
  doc.setTitle(meta.title)
  doc.setAuthor(meta.author)
  doc.setSubject(meta.subject)
  doc.setCreator(PRODUCER)
  doc.setProducer(PRODUCER)
  doc.setCreationDate(meta.date)
  doc.setModificationDate(meta.date)

  const xmpBytes = new TextEncoder().encode(xmp(meta))
  const metadata = context.stream(xmpBytes, { Type: "Metadata", Subtype: "XML", Length: xmpBytes.length })
  catalog.set(PDFName.of("Metadata"), context.register(metadata))

  const profile = context.register(context.flateStream(icc, { N: 3, Alternate: "DeviceRGB" }))
  const intent = context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: PDFString.of("sRGB"),
    Info: PDFString.of("sRGB IEC61966-2.1"),
    RegistryName: PDFString.of("http://www.color.org"),
    DestOutputProfile: profile
  })
  catalog.set(PDFName.of("OutputIntents"), context.obj([context.register(intent)]))

  const date = PDFString.fromDate(meta.date)
  const file = context.register(
    context.flateStream(attachment.bytes, {
      Type: "EmbeddedFile",
      Subtype: PDFName.of("text/xml"),
      Params: context.obj({ Size: PDFNumber.of(attachment.bytes.length), CreationDate: date, ModDate: date })
    })
  )
  const spec = context.register(
    context.obj({
      Type: "Filespec",
      F: PDFString.of(attachment.name),
      UF: PDFHexString.fromText(attachment.name),
      Desc: PDFHexString.fromText(attachment.description),
      AFRelationship: "Data",
      EF: context.obj({ F: file, UF: file })
    })
  )
  catalog.set(PDFName.of("AF"), context.obj([spec]))
  const names = catalog.lookupMaybe(PDFName.of("Names"), PDFDict) ?? context.obj({})
  names.set(PDFName.of("EmbeddedFiles"), context.obj({ Names: [PDFString.of(attachment.name), spec] }))
  catalog.set(PDFName.of("Names"), names)

  catalog.set(PDFName.of("Lang"), PDFString.of(meta.lang))
  const prefs = context.obj({ DisplayDocTitle: true })
  catalog.set(PDFName.of("ViewerPreferences"), prefs)

  // Trailer /ID is required by PDF/A; derive it from the content so output is deterministic.
  const id = PDFHexString.of(hex(sha256(attachment.bytes).slice(0, 16)))
  context.trailerInfo.ID = PDFArray.withContext(context)
  ;(context.trailerInfo.ID as PDFArray).push(id)
  ;(context.trailerInfo.ID as PDFArray).push(id)

  return doc.save({ useObjectStreams: false, addDefaultPage: false })
}
