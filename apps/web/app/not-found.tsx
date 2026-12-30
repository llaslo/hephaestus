import Link from "next/link";
import { Empty } from "./ui/parts";

export default function NotFound() {
  return (
    <div className="page">
      <Empty title="This page does not exist." actions={<Link className="btn" href="/briefs">Go to Briefs</Link>} />
    </div>
  );
}
