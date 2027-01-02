import EventManager from "@lomray/event-manager"
import natsort from "natsort"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import Button from "react-bootstrap/Button"
import Col from "react-bootstrap/Col"
import Form from "react-bootstrap/Form"
import Modal from "react-bootstrap/Modal"
import Row from "react-bootstrap/Row"
import { useTranslation } from "react-i18next"
import { BsFillPencilFill, BsFillTrash3Fill } from "react-icons/bs"
import { Link } from "react-router"
import { useImmer } from "use-immer"
import { useContext } from "../../context"
import { Pack } from "../../entities"
import { Events } from "../../events"
import HitService from "../../services/hits.service"
import { getErrorMessage } from "../../utils"

function DeletePackModal({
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
                    {t("deletePack")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {show ? (
                    <>
                        <p className="h2" id={question}>
                            {t("deletePackQuestion")}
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

function CreatePackModal({
    show,
    onHide,
}: {
    show: boolean
    onHide: (pack?: Pack) => void
}) {
    const hitService = useMemo(() => new HitService(), [])
    const { t } = useTranslation()
    const title = useId()
    const [name, setName] = useState("")
    const { showError } = useContext()

    return (
        <Modal aria-labelledby={title} show={show} onHide={onHide}>
            <Modal.Header closeButton closeLabel={t("cancel")}>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("createPack")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                <Form>
                    <Form.Group
                        className="mb-2"
                        controlId="formLocalPlayerName"
                    >
                        <Form.Label>{t("pack", { count: 1 })}</Form.Label>
                        <Form.Control
                            type="input"
                            placeholder={t("name")}
                            value={name}
                            onChange={(e) => setName(e.currentTarget.value)}
                        />
                    </Form.Group>
                    <Button
                        type="submit"
                        variant="primary"
                        disabled={name === ""}
                        onClick={async (e) => {
                            e.preventDefault()
                            try {
                                const pack = await hitService.createPack(name)
                                onHide(pack)
                                setName("")
                            } catch (e) {
                                showError(getErrorMessage(e))
                            }
                        }}
                    >
                        {t("createPack")}
                    </Button>
                </Form>
            </Modal.Body>
        </Modal>
    )
}

function EditPackModal({
    pack,
    show,
    onHide,
}: {
    pack: Pack
    show: boolean
    onHide: (pack?: Pack) => void
}) {
    const hitService = useMemo(() => new HitService(), [])
    const { t } = useTranslation()
    const title = useId()
    const [name, setName] = useState(pack.name)
    const { showError } = useContext()

    return (
        <Modal aria-labelledby={title} show={show} onHide={onHide}>
            <Modal.Header closeButton closeLabel={t("cancel")}>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("editPack")}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                <Form>
                    <Form.Group className="mb-2" controlId="formEditPack">
                        <Form.Label>{t("pack", { count: 1 })}</Form.Label>
                        <Form.Control
                            type="input"
                            placeholder={t("name")}
                            value={name}
                            onChange={(e) => setName(e.currentTarget.value)}
                        />
                    </Form.Group>
                    <Button
                        type="submit"
                        variant="primary"
                        disabled={name === ""}
                        onClick={async (e) => {
                            e.preventDefault()
                            try {
                                await hitService.updatePack(pack.id, name)
                                onHide(
                                    Pack.parse({
                                        name: name,
                                        id: pack.id,
                                        hits: pack.hits,
                                    }),
                                )
                            } catch (e) {
                                showError(getErrorMessage(e))
                            }
                        }}
                    >
                        {t("save")}
                    </Button>
                </Form>
            </Modal.Body>
        </Modal>
    )
}

export default function PacksModal({
    packs: initialPacks,
    onHide,
    show,
    selected,
}: {
    packs: Pack[]
    onHide: (selected: string[]) => void
    show: boolean
    selected?: string[]
}) {
    const sorter = useMemo(() => natsort(), [])
    const hitService = useMemo(() => new HitService(), [])
    const [packs, setPacks] = useImmer<Pack[]>([])
    const [selectedPacks, setSelectedPacks] = useImmer<string[]>([])
    const [showCreatePackModal, setShowCreatePackModal] = useState(false)
    const selectAllPacks = useRef<HTMLInputElement | null>(null)
    const { t } = useTranslation()
    const title = useId()
    const { user, showError } = useContext()
    const [showDeletePackModal, setShowDeletePackModal] = useImmer<boolean[]>(
        [],
    )
    const [showEditPackModal, setShowEditPackModal] = useImmer<boolean[]>([])
    const allPacksSelected =
        packs.length > 0 && selectedPacks.length === packs.length

    useEffect(() => {
        setShowDeletePackModal(
            Array.from({ length: packs.length }, () => false),
        )
        setShowEditPackModal(Array.from({ length: packs.length }, () => false))
    }, [packs, setShowDeletePackModal, setShowEditPackModal])

    useEffect(() => {
        setSelectedPacks(selected ? Array.from(selected) : [])
        setPacks(Array.from(initialPacks))
    }, [selected, setSelectedPacks, initialPacks, setPacks])

    useEffect(() => {
        if (selectAllPacks.current === null) return
        selectAllPacks.current.checked = allPacksSelected
        selectAllPacks.current.indeterminate =
            selectedPacks.length > 0 && selectedPacks.length !== packs.length
    }, [allPacksSelected, packs.length, selectedPacks.length, show])

    return (
        <Modal
            aria-labelledby={title}
            show={show}
            onHide={() => onHide(selectedPacks)}
        >
            <Modal.Header closeButton closeLabel={t("close")}>
                <Modal.Title as="h2" className="h4" id={title}>
                    {t("pack", { count: 2 })}
                </Modal.Title>
            </Modal.Header>
            <Modal.Body>
                {selected && user?.permissions.write_packs ? (
                    <>
                        <Button
                            aria-haspopup="dialog"
                            onClick={() => setShowCreatePackModal(true)}
                        >
                            {t("createPack")}
                        </Button>
                        <CreatePackModal
                            show={showCreatePackModal}
                            onHide={(pack) => {
                                if (pack) {
                                    const hadAllPacksSelected =
                                        selectedPacks.length === packs.length

                                    setPacks((packs) => {
                                        packs.push(pack)
                                    })
                                    if (hadAllPacksSelected) {
                                        setSelectedPacks((selectedPacks) => {
                                            selectedPacks.push(pack.id)
                                        })
                                    }
                                }
                                setShowCreatePackModal(false)
                            }}
                        />
                    </>
                ) : (
                    ""
                )}
                <Form>
                    {selected ? (
                        <Form.Group as={Row} className="mb-3">
                            <Col sm={10}>
                                <Form.Check
                                    ref={selectAllPacks}
                                    type="checkbox"
                                    checked={allPacksSelected}
                                    label={t("selectAll")}
                                    id="filter-select-all-packs"
                                    onChange={(e) => {
                                        if (e.currentTarget.checked) {
                                            setSelectedPacks(
                                                packs.map((pack) => pack.id),
                                            )
                                        } else {
                                            setSelectedPacks([])
                                        }
                                    }}
                                />
                            </Col>
                        </Form.Group>
                    ) : null}
                    {packs
                        .toSorted((a, b) => sorter(a.name, b.name))
                        .map((p, i) =>
                            selected ? (
                                <Form.Group
                                    as={Row}
                                    className="mb-3"
                                    key={`pack-${p.id}`}
                                >
                                    <Col sm={10}>
                                        <Form.Check
                                            type="checkbox"
                                            label={
                                                p.name +
                                                " (" +
                                                p.hits +
                                                " " +
                                                t("hit", { count: 2 }) +
                                                ")"
                                            }
                                            id={`pack-${p.id}`}
                                            key={`pack-${p.id}`}
                                            checked={selectedPacks.includes(
                                                p.id,
                                            )}
                                            onChange={() => {
                                                setSelectedPacks((packs) => {
                                                    if (packs.includes(p.id))
                                                        packs.splice(
                                                            packs.indexOf(p.id),
                                                            1,
                                                        )
                                                    else packs.push(p.id)
                                                })
                                            }}
                                        />
                                    </Col>
                                    {user?.permissions.write_packs ? (
                                        <>
                                            <Col sm={2}>
                                                <Button
                                                    aria-haspopup="dialog"
                                                    aria-label={t(
                                                        "editPackNamed",
                                                        { pack: p.name },
                                                    )}
                                                    title={t("editPackNamed", {
                                                        pack: p.name,
                                                    })}
                                                    onClick={() =>
                                                        setShowEditPackModal(
                                                            (s) => {
                                                                s[i] = true
                                                            },
                                                        )
                                                    }
                                                >
                                                    <BsFillPencilFill
                                                        aria-hidden={true}
                                                        size="2em"
                                                    />
                                                </Button>
                                            </Col>
                                            <Col sm={2}>
                                                <Button
                                                    aria-haspopup="dialog"
                                                    aria-label={t(
                                                        "deletePackNamed",
                                                        { pack: p.name },
                                                    )}
                                                    title={t(
                                                        "deletePackNamed",
                                                        { pack: p.name },
                                                    )}
                                                    onClick={() =>
                                                        setShowDeletePackModal(
                                                            (s) => {
                                                                s[i] = true
                                                            },
                                                        )
                                                    }
                                                >
                                                    <BsFillTrash3Fill
                                                        aria-hidden={true}
                                                        size="2em"
                                                    />
                                                </Button>
                                            </Col>
                                            <EditPackModal
                                                key={`edit-pack-${p.id}-${p.name}-${showEditPackModal[i]}`}
                                                pack={p}
                                                show={showEditPackModal[i]}
                                                onHide={(pack) => {
                                                    setShowEditPackModal(
                                                        (s) => {
                                                            s[i] = false
                                                        },
                                                    )
                                                    if (pack)
                                                        setPacks((packs) => {
                                                            packs[
                                                                packs.findIndex(
                                                                    (p) =>
                                                                        p.id ===
                                                                        pack.id,
                                                                )!
                                                            ] = pack
                                                        })
                                                }}
                                            />
                                            <DeletePackModal
                                                show={showDeletePackModal[i]}
                                                onHide={(yes) => {
                                                    setShowDeletePackModal(
                                                        (s) => {
                                                            s[i] = false
                                                        },
                                                    )
                                                    if (yes) {
                                                        ;(async () => {
                                                            try {
                                                                await hitService.deletePack(
                                                                    p.id,
                                                                )
                                                                setSelectedPacks(
                                                                    (
                                                                        selectedPacks,
                                                                    ) => {
                                                                        const index =
                                                                            selectedPacks.indexOf(
                                                                                p.id,
                                                                            )

                                                                        if (
                                                                            index !==
                                                                            -1
                                                                        ) {
                                                                            selectedPacks.splice(
                                                                                index,
                                                                                1,
                                                                            )
                                                                        }
                                                                    },
                                                                )
                                                                setPacks(
                                                                    (packs) => {
                                                                        packs.splice(
                                                                            packs.findIndex(
                                                                                (
                                                                                    pack,
                                                                                ) =>
                                                                                    pack.id ===
                                                                                    p.id,
                                                                            ),
                                                                            1,
                                                                        )
                                                                    },
                                                                )
                                                            } catch (e) {
                                                                showError(
                                                                    getErrorMessage(
                                                                        e,
                                                                    ),
                                                                )
                                                            }
                                                        })()
                                                    }
                                                }}
                                            />
                                        </>
                                    ) : (
                                        ""
                                    )}
                                </Form.Group>
                            ) : (
                                <Form.Group
                                    as={Row}
                                    className="mb-3"
                                    key={`pack-${p.id}`}
                                >
                                    <Col sm={10}>
                                        <Link to={`/hits/?packs=${p.id}`}>
                                            {`${p.name}`}
                                        </Link>
                                    </Col>
                                </Form.Group>
                            ),
                        )}
                </Form>
            </Modal.Body>
        </Modal>
    )
}
