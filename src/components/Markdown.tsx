import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Shared safe CommonMark/GFM rendering for kit documents, previews and streamed chat. */
export function Markdown({ text, variant = "document" }: { text: string; variant?: "document" | "chat" }) {
  return <div className={`markdown markdown-${variant}`}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
      a: ({ children, href }) => href && /^(https?:|mailto:)/i.test(href)
        ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
        : <span>{children}</span>,
      img: ({ alt }) => <span className="markdown-image-alt">{alt || "Image"}</span>,
      table: ({ children }) => <div className="markdown-table" role="region" aria-label="Table" tabIndex={0}><table>{children}</table></div>,
      th: ({ children, style }) => <th scope="col" style={style}>{children}</th>,
    }}>{text ?? ""}</ReactMarkdown>
  </div>;
}
