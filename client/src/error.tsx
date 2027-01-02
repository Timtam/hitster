import EventManager from "@lomray/event-manager"
import { useEffect, useRef } from "react"
import { Events, NotificationData } from "./events"

/**
 * What went wrong with a form. The text stands on the page for everybody who looks for it,
 * but it is no live region of its own: it is said through the queue of notifications, like
 * everything else that happens on the page.
 */
export default function Error({ text }: { text: string | undefined }) {
    // said when it shows up, not again when only its wording changes, e.g. with the language
    const said = useRef(false)

    useEffect(() => {
        if (text === undefined) said.current = false
        else if (!said.current) {
            said.current = true
            EventManager.publish(Events.notification, {
                text,
                // it is on the page already
                toast: false,
            } satisfies NotificationData)
        }
    }, [text])

    return text !== undefined ? (
        <div className="alert alert-danger">{text}</div>
    ) : null
}
