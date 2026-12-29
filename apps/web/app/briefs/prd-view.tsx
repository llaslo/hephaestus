import type { Prd } from "@hephaestus/core";

const List = ({ items }: { items: string[] }) => (items.length ? <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul> : <p className="muted">None.</p>);

/** A PRD as a person reads it. */
export function PrdView({ prd }: { prd: Prd }) {
  return (
    <div className="prd">
      <h3>Problem</h3>
      <p>{prd.problem}</p>
      <h3>Users</h3>
      <List items={prd.users} />
      <h3>Requirements</h3>
      <ul>{prd.requirements.map((r) => <li key={r.id}><strong>{r.id}</strong> {r.text}</li>)}</ul>
      <h3>Out of scope</h3>
      <List items={prd.out_of_scope} />
      <h3>Open questions</h3>
      <List items={prd.open_questions} />
    </div>
  );
}
