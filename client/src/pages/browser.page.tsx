import {
    closestCenter,
    DndContext,
    DragEndEvent,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
} from "@dnd-kit/core"
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Helmet } from "@dr.pogodin/react-helmet"
import EventManager from "@lomray/event-manager"
import { toCamelCase, toPascalCase } from "js-convert-case"
import {
    ReactNode,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react"
import Button from "react-bootstrap/Button"
import Col from "react-bootstrap/Col"
import Form from "react-bootstrap/Form"
import Pagination from "react-bootstrap/Pagination"
import Row from "react-bootstrap/Row"
import Spinner from "react-bootstrap/Spinner"
import Table from "react-bootstrap/Table"
import { useTranslation } from "react-i18next"
import { Link, useLoaderData, useSearchParams } from "react-router"
import { useImmer } from "use-immer"
import { useContext } from "../context"
import {
    HitQueryPart,
    HitSearchFilter,
    HitSearchQuery,
    Pack,
    PaginatedHitsResponse,
    SortBy,
    SortDirection,
} from "../entities"
import {
    Events,
    IssueCreatedData,
    IssueDeletedData,
    NotificationData,
} from "../events"
import FA from "../focus-anchor"
import { useRevalidate } from "../hooks"
import HitService from "../services/hits.service"
import PacksModal from "./browser/packs"

const PAGE_RANGE = 4
const PAGE_SIZE = 50
const PAGE_SKIPS = [10, 50, 100, 500, 1000]
const SEARCH_DELAY = 500
const SORT_BY_INDEX: SortBy[] = [
    SortBy.Title,
    SortBy.Artist,
    SortBy.BelongsTo,
    SortBy.Year,
]

export function SortableItem(props: { id: number; children: ReactNode }) {
    const { t } = useTranslation()
    const { attributes, listeners, setNodeRef, transform, transition } =
        useSortable({ id: props.id })

    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
    }
    const sortableAttributes = {
        ...attributes,
        "aria-roledescription": t("sortable"),
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            {...sortableAttributes}
            {...listeners}
        >
            {props.children}
        </div>
    )
}

export default function Browser() {
    const availablePacks = useLoaderData() as Pack[]
    const hitService = useMemo(() => new HitService(), [])
    const { t } = useTranslation()
    const [searching, setSearching] = useState(true)
    // counts the searches, so that only the answer to the latest one gets shown
    const latestSearch = useRef(0)
    const [draftQuery, setDraftQuery] = useState("")
    const [hitResults, setHitResults] = useState<PaginatedHitsResponse>({
        results: [],
        start: 0,
        end: 0,
        total: 0,
    } satisfies PaginatedHitsResponse)
    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    )
    const [showPacksModal, setShowPacksModal] = useImmer<boolean[]>([])
    const [showPackFilter, setShowPackFilter] = useState(false)
    const revalidate = useRevalidate()
    const { user, showError } = useContext()
    const canReadIssues = useMemo(
        () => user?.permissions.read_issues === true,
        [user],
    )
    const issueParts = useMemo(
        () => (canReadIssues ? [HitQueryPart.Issues] : undefined),
        [canReadIssues],
    )
    const [searchParams, setSearchParams] = useSearchParams()
    const availablePackIds = useMemo(
        () => availablePacks.map((pack) => pack.id),
        [availablePacks],
    )
    const getPacksQuery = useCallback(
        (selectedPacks: readonly string[]) => {
            if (selectedPacks.length === availablePackIds.length) return
            if (selectedPacks.length === 0) return []
            return Array.from(selectedPacks)
        },
        [availablePackIds.length],
    )
    const updateSearchParams = useCallback(
        (
            update: (params: URLSearchParams) => void,
            options?: { replace?: boolean },
        ) => {
            setSearchParams((current) => {
                const next = new URLSearchParams(current)
                update(next)
                return next
            }, options)
        },
        [setSearchParams],
    )
    const {
        filters,
        packs,
        packsQuery,
        page,
        query,
        sortBy,
        sortByItems,
        sortDirection,
    } = useMemo(() => {
        const currentPage = Math.max(
            parseInt(searchParams.get("p") ?? "1", 10) || 1,
            1,
        )
        const currentQuery = searchParams.get("q") ?? ""
        const packParams = searchParams.getAll("packs")
        const unpackedOnly =
            packParams.length > 0 && packParams.every((pack) => pack === "")
        const selectedPacks = unpackedOnly
            ? []
            : packParams.length === 0
              ? availablePackIds
              : availablePacks
                    .filter((pack) => packParams.includes(pack.id))
                    .map((pack) => pack.id)
        const parsedFilters = searchParams
            .getAll("filter")
            .reduce((acc, filterKey) => {
                const filter =
                    HitSearchFilter[
                        toPascalCase(filterKey) as keyof typeof HitSearchFilter
                    ]

                if (filter) acc.push(filter)
                return acc
            }, [] as HitSearchFilter[])
        const activeFilters = parsedFilters.filter(
            (filter) => filter !== HitSearchFilter.HasIssues || canReadIssues,
        )
        const currentSortDirection =
            SortDirection[
                toPascalCase(
                    searchParams.get("sort_direction") ?? "ascending",
                ) as keyof typeof SortDirection
            ] ?? SortDirection.Ascending

        let sortCriteria = searchParams.getAll("sort_by")

        if (sortCriteria.length === 0) sortCriteria = SORT_BY_INDEX
        else
            sortCriteria = sortCriteria.reduce((acc, sortKey) => {
                const criteria =
                    SortBy[toPascalCase(sortKey) as keyof typeof SortBy]

                if (criteria) acc.push(criteria)
                return acc
            }, [] as SortBy[])

        return {
            filters: activeFilters,
            packs: selectedPacks,
            packsQuery: unpackedOnly ? [] : getPacksQuery(selectedPacks),
            page: currentPage,
            query: currentQuery,
            sortBy: sortCriteria as SortBy[],
            sortByItems: (sortCriteria as SortBy[]).map(
                (criteria) => SORT_BY_INDEX.indexOf(criteria)!,
            ),
            sortDirection: currentSortDirection,
        }
    }, [
        searchParams,
        availablePackIds,
        availablePacks,
        canReadIssues,
        getPacksQuery,
    ])

    const search = useCallback(
        async (query: HitSearchQuery) => {
            const id = ++latestSearch.current

            setSearching(true)
            try {
                const results = await hitService.searchHits({
                    ...query,
                    parts: issueParts,
                })

                // a newer search is already running, only its answer counts
                if (id !== latestSearch.current) return

                EventManager.publish(Events.notification, {
                    toast: false,
                    interruptTts: true,
                    text:
                        results.total === 0
                            ? t("noHitsFound")
                            : t("showResults", {
                                  start: results.start,
                                  end: results.end,
                                  total: results.total,
                              }),
                } satisfies NotificationData)
                setHitResults(results)
                setShowPacksModal(
                    Array.from({ length: results.results.length }, () => false),
                )
            } catch {
                if (id === latestSearch.current) showError(t("searchFailed"))
            } finally {
                if (id === latestSearch.current) setSearching(false)
            }
        },
        [
            hitService,
            setSearching,
            setHitResults,
            setShowPacksModal,
            showError,
            t,
            issueParts,
        ],
    )

    // there is always a first page, even without any results
    const pageCount = useMemo(
        () => Math.max(1, Math.ceil(hitResults.total / PAGE_SIZE)),
        [hitResults.total],
    )

    const mapSortByIndexToElement = useCallback(
        (i: number) => (
            <SortableItem id={i} key={`sort-by-${i}`}>
                <li key={"sort-by-" + SORT_BY_INDEX[i]}>
                    {t(toCamelCase(SORT_BY_INDEX[i]))}
                </li>
            </SortableItem>
        ),
        [t],
    )

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            const { active, over } = event

            if (over === null) return

            if (active.id !== over.id) {
                const oldIndex = sortByItems.indexOf(active.id as number)
                const newIndex = sortByItems.indexOf(over.id as number)

                const sortBy = arrayMove(sortByItems, oldIndex, newIndex)

                updateSearchParams((params) => {
                    params.delete("sort_by")
                    sortBy
                        .map((i) => SORT_BY_INDEX[i])
                        .forEach((criteria) =>
                            params.append("sort_by", criteria),
                        )
                    params.set("p", "1")
                })
            }
        },
        [sortByItems, updateSearchParams],
    )

    useEffect(() => {
        void search({
            start: (page - 1) * PAGE_SIZE + 1,
            amount: PAGE_SIZE,
            sort_by: sortBy,
            sort_direction: sortDirection,
            query,
            packs: packsQuery,
            filters,
        } satisfies HitSearchQuery)
    }, [filters, page, packsQuery, query, search, sortBy, sortDirection])

    // the answer to a search doesn't count anymore once the page was left
    useEffect(
        () => () => {
            latestSearch.current += 1
        },
        [],
    )

    useEffect(() => {
        setDraftQuery(query)
    }, [query])

    useEffect(() => {
        if (draftQuery === query) return

        const timer = setTimeout(() => {
            updateSearchParams(
                (params) => {
                    params.set("q", draftQuery)
                    params.set("p", "1")
                },
                { replace: true },
            )
        }, SEARCH_DELAY)

        return () => {
            clearTimeout(timer)
        }
    }, [draftQuery, query, updateSearchParams])

    useEffect(() => {
        if (!canReadIssues) return

        const unsubscribeIssueCreated = EventManager.subscribe(
            Events.issueCreated,
            (e: IssueCreatedData) => {
                setHitResults((current) => {
                    const resultIndex = current.results.findIndex(
                        (hit) => hit.id === e.issue.hit_id,
                    )

                    if (resultIndex === -1) return current

                    const hit = current.results[resultIndex]
                    const existingIssues = hit.issues ?? []

                    if (
                        existingIssues.some((issue) => issue.id === e.issue.id)
                    ) {
                        return current
                    }

                    const results = [...current.results]
                    results[resultIndex] = {
                        ...hit,
                        issues: [...existingIssues, e.issue],
                    }

                    return {
                        ...current,
                        results,
                    }
                })
            },
        )

        const unsubscribeIssueDeleted = EventManager.subscribe(
            Events.issueDeleted,
            (e: IssueDeletedData) => {
                setHitResults((current) => {
                    const resultIndex = current.results.findIndex(
                        (hit) => hit.id === e.hitId,
                    )

                    if (resultIndex === -1) return current

                    const hit = current.results[resultIndex]
                    const existingIssues = hit.issues ?? []
                    const issues = existingIssues.filter(
                        (issue) => issue.id !== e.issueId,
                    )

                    if (issues.length === existingIssues.length) {
                        return current
                    }

                    const results = [...current.results]
                    results[resultIndex] = {
                        ...hit,
                        issues,
                    }

                    return {
                        ...current,
                        results,
                    }
                })
            },
        )

        return () => {
            unsubscribeIssueCreated()
            unsubscribeIssueDeleted()
        }
    }, [canReadIssues])

    return (
        <>
            <Helmet>
                <title>{t("browseHits")} - Hitster</title>
            </Helmet>
            <FA>
                <h2>{t("browseHits")}</h2>
            </FA>
            <Row>
                <Col>
                    <search>
                        <h3>{t("search")}</h3>
                        <Form onSubmit={(e) => e.preventDefault()}>
                            <Form.Group className="mb-2">
                                <Form.Control
                                    type="search"
                                    placeholder={t("search")}
                                    value={draftQuery}
                                    onChange={(e) => {
                                        setDraftQuery(e.currentTarget.value)
                                    }}
                                />
                            </Form.Group>
                            <Form.Group className="mb-2">
                                <fieldset>
                                    <legend>{t("sortBy")}</legend>
                                    <span className="visually-hidden">
                                        {t("reorderHintARIA")}
                                    </span>
                                    <span aria-hidden={true}>
                                        {t("reorderHintVisual")}
                                    </span>
                                    <ul>
                                        <DndContext
                                            accessibility={{
                                                announcements: {
                                                    onDragStart: ({ active }) =>
                                                        t("dragStart", {
                                                            draggable: t(
                                                                toCamelCase(
                                                                    SORT_BY_INDEX[
                                                                        active.id as number
                                                                    ],
                                                                ),
                                                            ),
                                                        }),
                                                    onDragOver: ({
                                                        active,
                                                        over,
                                                    }) => {
                                                        if (over) {
                                                            return t(
                                                                "dragOverDroppable",
                                                                {
                                                                    draggable:
                                                                        t(
                                                                            toCamelCase(
                                                                                SORT_BY_INDEX[
                                                                                    active.id as number
                                                                                ],
                                                                            ),
                                                                        ),
                                                                    droppable:
                                                                        t(
                                                                            toCamelCase(
                                                                                SORT_BY_INDEX[
                                                                                    over.id as number
                                                                                ],
                                                                            ),
                                                                        ),
                                                                },
                                                            )
                                                        }
                                                        return t(
                                                            "dragNotOverDroppable",
                                                            {
                                                                draggable: t(
                                                                    toCamelCase(
                                                                        SORT_BY_INDEX[
                                                                            active.id as number
                                                                        ],
                                                                    ),
                                                                ),
                                                            },
                                                        )
                                                    },
                                                    onDragEnd: ({
                                                        active,
                                                        over,
                                                    }) => {
                                                        if (over) {
                                                            return t(
                                                                "dragEndOverDroppable",
                                                                {
                                                                    draggable:
                                                                        t(
                                                                            toCamelCase(
                                                                                SORT_BY_INDEX[
                                                                                    active.id as number
                                                                                ],
                                                                            ),
                                                                        ),
                                                                    droppable:
                                                                        t(
                                                                            toCamelCase(
                                                                                SORT_BY_INDEX[
                                                                                    over.id as number
                                                                                ],
                                                                            ),
                                                                        ),
                                                                },
                                                            )
                                                        }

                                                        return t(
                                                            "dragEndNotOverDroppable",
                                                            {
                                                                draggable: t(
                                                                    toCamelCase(
                                                                        SORT_BY_INDEX[
                                                                            active.id as number
                                                                        ],
                                                                    ),
                                                                ),
                                                            },
                                                        )
                                                    },
                                                    onDragCancel: ({
                                                        active,
                                                    }) =>
                                                        t("dragCanceled", {
                                                            draggable: t(
                                                                toCamelCase(
                                                                    SORT_BY_INDEX[
                                                                        active.id as number
                                                                    ],
                                                                ),
                                                            ),
                                                        }),
                                                },
                                                screenReaderInstructions: {
                                                    draggable: t(
                                                        "reorderInstructions",
                                                    ),
                                                },
                                            }}
                                            sensors={sensors}
                                            collisionDetection={closestCenter}
                                            onDragEnd={handleDragEnd}
                                        >
                                            <SortableContext
                                                items={sortByItems}
                                                strategy={
                                                    verticalListSortingStrategy
                                                }
                                            >
                                                {sortByItems.map((id) =>
                                                    mapSortByIndexToElement(id),
                                                )}
                                            </SortableContext>
                                        </DndContext>
                                    </ul>
                                </fieldset>
                            </Form.Group>
                            <Form.Group className="mb-2">
                                <fieldset>
                                    <legend>{t("sortDirection")}</legend>
                                    <div className="form-check">
                                        <input
                                            type="radio"
                                            className="form-check-input"
                                            id="sort-direction-ascending"
                                            checked={
                                                sortDirection ===
                                                SortDirection.Ascending
                                            }
                                            onChange={() => {
                                                updateSearchParams((params) => {
                                                    params.set(
                                                        "sort_direction",
                                                        SortDirection.Ascending,
                                                    )
                                                    params.set("p", "1")
                                                })
                                            }}
                                        />
                                        <label
                                            htmlFor="sort-direction-ascending"
                                            className="form-check-label"
                                        >
                                            {t("ascending")}
                                        </label>
                                    </div>
                                    <div className="form-check">
                                        <input
                                            type="radio"
                                            className="form-check-input"
                                            id="sort-direction-descending"
                                            checked={
                                                sortDirection ===
                                                SortDirection.Descending
                                            }
                                            onChange={() => {
                                                updateSearchParams((params) => {
                                                    params.set(
                                                        "sort_direction",
                                                        SortDirection.Descending,
                                                    )
                                                    params.set("p", "1")
                                                })
                                            }}
                                        />
                                        <label
                                            htmlFor="sort-direction-descending"
                                            className="form-check-label"
                                        >
                                            {t("descending")}
                                        </label>
                                    </div>
                                </fieldset>
                            </Form.Group>
                            {canReadIssues ? (
                                <Form.Group className="mb-2">
                                    <div className="form-check">
                                        <input
                                            type="checkbox"
                                            className="form-check-input"
                                            id="filter-has-issues"
                                            checked={filters.includes(
                                                HitSearchFilter.HasIssues,
                                            )}
                                            onChange={() => {
                                                const hasIssuesFilterEnabled =
                                                    filters.includes(
                                                        HitSearchFilter.HasIssues,
                                                    )
                                                const updatedFilters =
                                                    hasIssuesFilterEnabled
                                                        ? filters.filter(
                                                              (filter) =>
                                                                  filter !==
                                                                  HitSearchFilter.HasIssues,
                                                          )
                                                        : [
                                                              ...filters,
                                                              HitSearchFilter.HasIssues,
                                                          ]

                                                updateSearchParams((params) => {
                                                    params.delete("filter")
                                                    updatedFilters.forEach(
                                                        (filter) =>
                                                            params.append(
                                                                "filter",
                                                                filter,
                                                            ),
                                                    )
                                                    params.set("p", "1")
                                                })
                                            }}
                                        />
                                        <label
                                            htmlFor="filter-has-issues"
                                            className="form-check-label"
                                        >
                                            {t("hasIssues")}
                                        </label>
                                    </div>
                                </Form.Group>
                            ) : null}
                            <Form.Group className="mb-2">
                                <Button
                                    aria-expanded={false}
                                    onClick={(e) => {
                                        e.preventDefault()
                                        setShowPackFilter(true)
                                    }}
                                >
                                    {t("pack", {
                                        count: availablePacks.length,
                                    }) +
                                        ": " +
                                        `${packs.length} / ${availablePacks.length}`}
                                </Button>
                                <PacksModal
                                    selected={packs}
                                    packs={availablePacks}
                                    show={showPackFilter}
                                    onHide={(selected) => {
                                        const nextPacksQuery =
                                            getPacksQuery(selected)

                                        setShowPackFilter(false)
                                        revalidate()
                                        updateSearchParams((params) => {
                                            params.delete("packs")
                                            if (
                                                nextPacksQuery !== undefined &&
                                                nextPacksQuery.length === 0
                                            ) {
                                                params.set("packs", "")
                                            } else if (
                                                nextPacksQuery !== undefined
                                            ) {
                                                selected.forEach((pack) =>
                                                    params.append(
                                                        "packs",
                                                        pack,
                                                    ),
                                                )
                                            }
                                            params.set("p", "1")
                                        })
                                    }}
                                />
                            </Form.Group>
                        </Form>
                    </search>
                </Col>
            </Row>
            <Row>
                <Col>
                    {searching ? (
                        <Spinner animation="border" role="status">
                            <span className="visually-hidden">
                                {t("loading")}
                            </span>
                        </Spinner>
                    ) : (
                        ""
                    )}
                    {user?.permissions.write_hits ? (
                        <>
                            <Link to="/hits/create">{t("createHit")}</Link>
                            <Button
                                onClick={async () => {
                                    const yml = await hitService.exportHits(
                                        query,
                                        packsQuery,
                                    )
                                    const elem = document.createElement("a")
                                    elem.setAttribute(
                                        "href",
                                        `data:application/x-yaml;charset=utf-8,${encodeURIComponent(yml)}`,
                                    )
                                    elem.setAttribute("download", "hits.yml")
                                    elem.click()
                                    EventManager.publish(Events.downloadStarted)
                                }}
                            >
                                {t("exportHits")}
                            </Button>
                        </>
                    ) : (
                        ""
                    )}
                    <Table responsive>
                        <thead>
                            <tr>
                                <th scope="col">{t("title")}</th>
                                <th scope="col">{t("artist")}</th>
                                <th scope="col">{t("year")}</th>
                                <th scope="col">{t("belongsTo")}</th>
                                {canReadIssues ? (
                                    <th scope="col">{t("issues")}</th>
                                ) : null}
                                <th scope="col">{t("pack", { count: 2 })}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {hitResults.results.map((hit, i) => (
                                <tr key={hit.id}>
                                    <td>
                                        <Link to={"/hits/" + hit.id}>
                                            {hit.title}
                                        </Link>
                                    </td>
                                    <td>{hit.artist}</td>
                                    <td>{hit.year}</td>
                                    <td>{hit.belongs_to}</td>
                                    {canReadIssues ? (
                                        <td>{hit.issues?.length ?? 0}</td>
                                    ) : null}
                                    <td>
                                        <Button
                                            aria-expanded={false}
                                            onClick={() =>
                                                setShowPacksModal((v) => {
                                                    v[i] = true
                                                })
                                            }
                                        >
                                            {t("pack", {
                                                count: hit.packs.length,
                                            }) +
                                                ": " +
                                                hit.packs.length}
                                        </Button>
                                        <PacksModal
                                            show={showPacksModal[i]}
                                            onHide={() =>
                                                setShowPacksModal((v) => {
                                                    v[i] = false
                                                })
                                            }
                                            packs={availablePacks.filter((p) =>
                                                hit.packs.includes(p.id),
                                            )}
                                        />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </Table>
                    <Pagination>
                        <Pagination.Item
                            key="page-first"
                            disabled={page === 1}
                            onClick={() => {
                                updateSearchParams((params) => {
                                    params.set("p", "1")
                                })
                            }}
                        >
                            {t("first")}
                        </Pagination.Item>
                        <Pagination.Item
                            key="page-previous"
                            disabled={page === 1}
                            onClick={() => {
                                updateSearchParams((params) => {
                                    params.set("p", `${page - 1}`)
                                })
                            }}
                        >
                            {t("previous")}
                        </Pagination.Item>
                        {Array.from({ length: pageCount }, (_, i) => i).flatMap(
                            (i) => {
                                const pages = []

                                if (
                                    (i < page + PAGE_RANGE &&
                                        i >= page - PAGE_RANGE - 1) ||
                                    PAGE_SKIPS.includes(Math.abs(i - page + 1))
                                )
                                    pages.push(
                                        <Pagination.Item
                                            key={`page-${i + 1}`}
                                            active={i + 1 === page}
                                            activeLabel={t("current")}
                                            onClick={() => {
                                                updateSearchParams((params) => {
                                                    params.set("p", `${i + 1}`)
                                                })
                                            }}
                                        >
                                            {i + 1}
                                        </Pagination.Item>,
                                    )

                                if (
                                    i === page + PAGE_RANGE - 1 ||
                                    PAGE_SKIPS.includes(Math.abs(i - page + 1))
                                )
                                    pages.push(
                                        <Pagination.Item
                                            as="div"
                                            key={`page-div-${i + 1}`}
                                        >
                                            ...
                                        </Pagination.Item>,
                                    )

                                return pages
                            },
                        )}
                        <Pagination.Item
                            key="page-next"
                            disabled={page >= pageCount}
                            onClick={() => {
                                updateSearchParams((params) => {
                                    params.set("p", `${page + 1}`)
                                })
                            }}
                        >
                            {t("next")}
                        </Pagination.Item>
                        <Pagination.Item
                            key="page-last"
                            disabled={page >= pageCount}
                            onClick={() => {
                                updateSearchParams((params) => {
                                    params.set("p", `${pageCount}`)
                                })
                            }}
                        >
                            {t("last")}
                        </Pagination.Item>
                    </Pagination>
                </Col>
            </Row>
        </>
    )
}
