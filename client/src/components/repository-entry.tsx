import { Link } from "react-router-dom";
import { ArrowRight, GitBranch } from "lucide-react";

/** Local import utilities never imply an indexed repository or a provider connection. */
export function RepositoryEntry({ description }: { description: string }) {
  return (
    <section className="repository-entry" aria-label="Repository workspace">
      <GitBranch aria-hidden="true" size={20} />
      <div><strong>Working with an indexed repository?</strong><p>{description}</p></div>
      <Link to="/new">Open repositories <ArrowRight size={16} aria-hidden="true" /></Link>
    </section>
  );
}
