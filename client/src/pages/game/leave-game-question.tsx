import EventManager from "@lomray/event-manager"
import { useEffect, useId } from "react"
import Button from "react-bootstrap/Button"
import Modal from "react-bootstrap/Modal"
import { useTranslation } from "react-i18next"
import { Events } from "../../events"

export default function LeaveGameQuestion({
    show,
    onHide,
}: {
    show: boolean
    onHide: (yes: boolean) => void
}) {
    const { t } = useTranslation()
    const title = useId()
    const question = useId()

    useEffect(() => {
        if (show) EventManager.publish(Events.popup)
    }, [show])

    return (
        <Modal
            aria-labelledby={title}
            aria-describedby={question}
            show={show}
            onHide={() => {}}
        >
            <Modal.Header>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("leaveGame")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {show ? (
                    <>
                        <p className="h2" id={question}>
                            {t("leaveGameQuestion")}
                        </p>
                        <Button onClick={() => onHide(false)}>{t("no")}</Button>
                        <Button onClick={() => onHide(true)}>{t("yes")}</Button>
                    </>
                ) : (
                    ""
                )}
            </Modal.Body>
        </Modal>
    )
}
