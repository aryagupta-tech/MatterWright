import Link from "next/link";
import { Shell } from "../components/Shell";
import { Empty } from "../components/ui";
export default function NotFound() { return <Shell><div className="page"><Empty title="There is no page here" action={<Link className="btn btn-main" href="/">Go to the start page</Link>}>The link may be old or incomplete.</Empty></div></Shell>; }
