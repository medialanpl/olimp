import { Navigate, useLocation } from "react-router";
import { legacyTarget } from "@/lib/spaces";

// The workspaces view before Manager mode: its addresses (bookmarks, links in notifications and
// e-mails) lead to the matching manager page; a card's or question's anchor goes along, but for
// one in a goal's chat, which the manager's chat does not hold.
export function SpacesRedirect() {
    const { pathname, hash } = useLocation();
    const target = legacyTarget(pathname);
    const keep = target.startsWith("/manager/") && !pathname.includes("/goals/");
    return <Navigate to={`${target}${keep ? hash : ""}`} replace />;
}
