import { useId } from "react"
import Modal from "react-bootstrap/Modal"
import { useTranslation } from "react-i18next"

export default function ErrorModal({
    error,
    onHide,
}: {
    error?: string
    onHide: () => void
}) {
    const { t } = useTranslation()
    const title = useId()
    const message = useId()

    return (
        <Modal
            aria-labelledby={title}
            aria-describedby={message}
            show={error !== undefined}
            onHide={onHide}
        >
            <Modal.Header closeButton closeLabel={t("close")}>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("error")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {error !== undefined ? (
                    <>
                        <p id={message}>{error}</p>
                    </>
                ) : (
                    ""
                )}
            </Modal.Body>
        </Modal>
    )
}
