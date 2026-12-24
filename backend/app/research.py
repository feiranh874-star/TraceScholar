"""Research retrieval and evidence-grounded answer endpoints."""

import math
import re
from collections import Counter

from fastapi import APIRouter, HTTPException, Request

from app.config import Settings
from app.llm import LLMServiceError, generate_grounded_answer
from app.models import (
    AgentResponse,
    AgentStepRecord,
    AnswerCitationRecord,
    AnswerResponse,
    ComparisonRequest,
    ComparisonMapRequest,
    ComparisonRelevanceRequest,
    LibraryMentionRequest,
    RetrievalEvidenceRecord,
    RetrievalRequest,
    RetrievalResponse,
)
from app import papers as paper_store
from app.retrieval import search_evidence, tokenize


router = APIRouter(prefix="/api/research", tags=["research"])

COMPARISON_DIMENSIONS = {
    "problem": {
        "label": "研究问题与目标",
        "query": "research question problem motivation objective aim goal contribution hypothesis",
    },
    "method": {
        "label": "方法与技术路线",
        "query": "proposed method approach architecture algorithm mechanism pipeline model",
    },
    "experiment": {
        "label": "数据与实验设置",
        "query": "dataset benchmark experimental setup training evaluation baseline implementation",
    },
    "results": {
        "label": "主要结果与适用条件",
        "query": "main results findings performance metric accuracy score evaluation results",
    },
    "limitations": {
        "label": "局限与未来工作",
        "query": "limitations future work further research shortcomings discussion conclusion",
    },
}

RELEVANCE_GENERIC_TERMS = {
    "abstract", "approach", "based", "different", "effect", "evaluate", "evaluation",
    "experiment", "experiments", "method", "methods", "model", "models", "paper",
    "performance", "propose", "proposed", "result", "results", "show", "shows",
    "study", "system", "systems", "task", "tasks", "use", "used", "uses", "using",
}


INTENT_MARKERS = {
    "definition": ("什么是", "是什么", "何为", "指什么", "定义", "define", "explain", "what is", "what are"),
    "method": ("如何", "怎么", "怎样", "为什么", "原理", "机制", "how ", "why ", "method"),
    "result": ("结果", "实验", "指标", "bleu", "accuracy", "result", "performance", "score"),
    "comparison": ("比较", "对比", "区别", "差异", "compare", "difference", "versus", " vs "),
    "summary": ("总结", "概括", "摘要", "summarize", "summary", "overview"),
}
INTENT_LABELS = {
    "definition": "概念解释",
    "method": "方法原理",
    "result": "实验结果",
    "comparison": "比较分析",
    "summary": "内容概括",
    "general": "一般问题",
}
EVIDENCE_ONLY_PREFIXES = (
    re.compile(r"^\s*(?:请)?(?:只检索原文|只找原文|查找原文|找证据|检索证据)\s*[：:，,]?\s*", re.IGNORECASE),
    re.compile(r"^\s*(?:please\s+)?(?:only\s+)?(?:find|search(?:\s+for)?)\s+(?:the\s+)?evidence(?:\s+(?:for|about))?\s*[:：]?\s*", re.IGNORECASE),
    re.compile(r"^\s*(?:please\s+)?show\s+(?:me\s+)?(?:the\s+)?(?:sources|evidence)(?:\s+(?:for|about))?\s*[:：]?\s*", re.IGNORECASE),
)


def _classify_intent(question: str) -> str:
    normalized = question.casefold().strip()
    for intent in ("comparison", "summary", "result", "definition", "method"):
        if any(marker in normalized for marker in INTENT_MARKERS[intent]):
            return intent
    return "general"


def _wants_evidence_only(question: str) -> bool:
    return any(pattern.match(question) for pattern in EVIDENCE_ONLY_PREFIXES)


def _question_for_evidence_search(question: str, retrieve_only: bool) -> str:
    if not retrieve_only:
        return question
    for pattern in EVIDENCE_ONLY_PREFIXES:
        cleaned = pattern.sub("", question, count=1)
        if cleaned != question:
            return cleaned.strip() or question
    return question


def _comparison_query_for_paper(question: str, paper: dict) -> str:
    """Translate the initial demo papers' comparison concepts into their source terminology."""

    title = " ".join((paper.get("title") or "", paper.get("filename") or "")).casefold()
    normalized_question = question.casefold()
    asks_training = any(term in normalized_question for term in ("训练", "预训练", "training", "objective"))
    asks_data = any(term in normalized_question for term in ("数据", "dataset", "data"))
    asks_transfer = any(term in normalized_question for term in ("迁移", "下游", "transfer", "few-shot", "zero-shot"))
    asks_method = any(term in normalized_question for term in ("如何", "怎么", "怎样", "how", "method"))

    aliases = []
    if "learning transferable visual models" in title or "2103.00020" in title:
        if asks_training:
            aliases.append("CLIP contrastive image text pretraining objective")
        if asks_data:
            aliases.append("image text pairs internet dataset")
        if asks_transfer:
            aliases.append("zero-shot transfer without supervised adaptation")
            if asks_method:
                aliases.append("how image classification image encoder text encoder cosine similarity softmax")
    elif (
        "language models are few-shot learners" in title
        or "语言模型是少样本学习器" in title
        or "2005.14165" in title
    ):
        if asks_training:
            aliases.append("GPT-3 autoregressive language model objective")
        if asks_data:
            aliases.append("Common Crawl WebText books training dataset")
        if asks_transfer:
            aliases.append("few-shot in-context learning without gradient updates or fine-tuning")

    # Prefer short, source-aligned terms for retrieval. The original question
    # remains unchanged in the prompt sent to the answer model.
    return " ".join(aliases) if aliases else question


def _answer_with_evidence(
    question: str,
    items: list[RetrievalEvidenceRecord],
    total_candidates: int,
    settings: Settings,
    answer_mode: str = "general",
    required_paper_ids: set[str] | None = None,
) -> AnswerResponse:
    if not all((settings.llm_base_url, settings.llm_api_key, settings.llm_model)):
        raise HTTPException(
            status_code=503,
            detail="模型服务尚未配置，请设置 LLM_BASE_URL、LLM_MODEL 和 LLM_API_KEY。",
        )
    try:
        answer = generate_grounded_answer(
            question,
            items,
            base_url=settings.llm_base_url,
            api_key=settings.llm_api_key,
            model=settings.llm_model,
            timeout_seconds=settings.llm_timeout_seconds,
            answer_mode=answer_mode,
        )
    except LLMServiceError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    referenced = {int(value) for value in re.findall(r"\[E(\d+)\]", answer, flags=re.IGNORECASE)}
    valid_references = {index for index in referenced if 1 <= index <= len(items)}
    answer = re.sub(
        r"\[E(\d+)\]",
        lambda match: match.group(0) if int(match.group(1)) in valid_references else "",
        answer,
        flags=re.IGNORECASE,
    )
    citations = [
        AnswerCitationRecord(citation_id=f"E{index}", **item.model_dump())
        for index, item in enumerate(items, start=1)
        if index in valid_references
    ]
    if required_paper_ids:
        cited_papers = {citation.source.paper_id for citation in citations}
        if not required_paper_ids.issubset(cited_papers) and answer.strip().rstrip("。") != "当前资料不足":
            raise HTTPException(
                status_code=502,
                detail="比较回答没有引用每一篇所选论文的证据，请重试。",
            )
    insufficient = answer.strip().rstrip("。") == "当前资料不足"
    if not insufficient and not citations:
        raise HTTPException(status_code=502, detail="模型回答未包含有效证据引用，请重试。")
    return AnswerResponse(
        question=question,
        answer=answer,
        insufficient=insufficient,
        provider=settings.llm_provider or "deepseek",
        model=settings.llm_model,
        citations=citations,
        items=items,
        total_candidates=total_candidates,
    )


def _collection_scope(request: RetrievalRequest | LibraryMentionRequest) -> tuple[str | None, str | None]:
    """Validate a logical folder without converting an empty folder into all papers."""
    if request.collection_id is None:
        return None, None
    if request.paper_ids:
        raise HTTPException(422, "请选择收藏夹或单篇论文中的一种检索范围。")
    from app.organizer import _collections, _find
    collection = _find(_collections(), request.collection_id)
    return collection["id"], collection["name"]


@router.post("/mentions")
def library_mentions(request: LibraryMentionRequest) -> dict:
    """Group every qualifying body match by paper without a top-k paper cap."""
    collection_id, collection_name = _collection_scope(request)
    evidence, total_candidates = search_evidence(
        request.question, limit=None, exclude_references=True, concept_search=True,
        paper_ids=request.paper_ids, collection_id=collection_id,
    )
    groups = {}
    for item in evidence:
        key = item.source.paper_id
        group = groups.setdefault(key, {
            "paper_id": key, "title": item.paper_title or item.filename,
            "filename": item.filename, "version_label": item.source.version_label,
            "matched_passages": 0, "pages": set(), "items": [],
        })
        group["matched_passages"] += 1
        group["pages"].update(range(item.source.page_start, item.source.page_end + 1))
        if len(group["items"]) < 3:
            group["items"].append(item.model_dump())
    ordered = list(groups.values())  # First occurrence follows relevance order.
    for group in ordered:
        group["pages"] = sorted(group["pages"])
    total = len(ordered)
    total_pages = max(1, (total + request.page_size - 1) // request.page_size)
    page = min(request.page, total_pages)
    start = (page - 1) * request.page_size
    return {
        "question": request.question, "total_papers": total,
        "scanned_papers": sum(1 for p in paper_store._all_metadata()
                              if (not request.paper_ids or p["paper_id"] in request.paper_ids)
                              and (collection_id is None or collection_id in p.get("collection_ids", []))),
        "collection_name": collection_name,
        "total_candidates": total_candidates, "page": page,
        "page_size": request.page_size, "total_pages": total_pages,
        "items": ordered[start:start + request.page_size],
        "notice": "按正文关键词及已支持的中英术语匹配，排除已识别的参考文献区。结果为相关原文线索，请打开原页核对；不保证覆盖所有同义表达。",
    }


@router.post("/retrieve")
def retrieve_evidence(request: RetrievalRequest) -> RetrievalResponse:
    """Return ranked paper passages without calling an external model."""

    collection_id, _ = _collection_scope(request)
    items, total_candidates = search_evidence(
        request.question,
        paper_ids=request.paper_ids,
        collection_id=collection_id,
        limit=request.limit,
        diversify_by_work=not request.paper_ids,
    )
    return RetrievalResponse(
        question=request.question,
        total_candidates=total_candidates,
        items=items,
    )


@router.post("/answer")
def answer_from_evidence(request: RetrievalRequest, http_request: Request) -> AnswerResponse:
    """Generate an answer while preserving citations from verified local evidence."""

    collection_id, _ = _collection_scope(request)
    items, total_candidates = search_evidence(
        request.question,
        paper_ids=request.paper_ids,
        collection_id=collection_id,
        limit=request.limit,
        diversify_by_work=not request.paper_ids,
    )
    if not items:
        return AnswerResponse(
            question=request.question, insufficient=True, total_candidates=total_candidates,
        )

    return _answer_with_evidence(
        request.question, items, total_candidates, http_request.app.state.settings,
    )


@router.post("/agent", response_model=AgentResponse)
def research_agent(request: RetrievalRequest, http_request: Request) -> AgentResponse:
    """Route evidence-only questions or run the grounded-answer tool sequence."""

    collection_id, _ = _collection_scope(request)
    intent = _classify_intent(request.question)
    if intent == "comparison" and len(request.paper_ids) > 1:
        if len(request.paper_ids) > 30:
            raise HTTPException(status_code=422, detail="一次最多比较 30 篇论文。")
        if len(set(request.paper_ids)) != len(request.paper_ids):
            raise HTTPException(status_code=422, detail="比较论文不能重复选择。")
        return compare_papers(
            ComparisonRequest(
                question=request.question,
                paper_ids=request.paper_ids,
                limit=max(2, request.limit, len(request.paper_ids) * 2),
            ),
            http_request,
        )
    retrieve_only = _wants_evidence_only(request.question)
    route = "retrieve_only" if retrieve_only else "grounded_answer"
    steps = [
        AgentStepRecord(
            tool="intent_router",
            status="done",
            detail=f"识别为{INTENT_LABELS[intent]}问题。",
        ),
        AgentStepRecord(
            tool="tool_selector",
            status="done",
            detail=(
                "选择只检索原文工具。"
                if retrieve_only else f"选择{INTENT_LABELS[intent]}证据问答流程。"
            ),
        ),
    ]

    retrieval_question = _question_for_evidence_search(request.question, retrieve_only)
    items, total_candidates = search_evidence(
        retrieval_question,
        paper_ids=request.paper_ids,
        collection_id=collection_id,
        limit=request.limit,
        diversify_by_work=not request.paper_ids,
    )
    steps.append(AgentStepRecord(
        tool="retrieve_evidence",
        status="done",
        detail=f"检查 {total_candidates} 个文本块，找到 {len(items)} 条候选证据。",
    ))
    verified_items = [
        item for item in items
        if item.text.strip() and item.source.page_start >= 1 and item.source.paper_id
    ]
    sufficient = bool(verified_items)
    steps.append(AgentStepRecord(
        tool="evidence_gate",
        status="done" if sufficient else "skipped",
        detail=(
            f"{len(verified_items)} 条证据均包含原文和有效页码。"
            if sufficient else "没有通过证据检查的片段，停止生成，避免无依据回答。"
        ),
    ))
    if not sufficient:
        return AgentResponse(
            question=request.question,
            insufficient=True,
            total_candidates=total_candidates,
            intent=intent,
            route=route,
            steps=steps,
        )

    if retrieve_only:
        steps.append(AgentStepRecord(
            tool="generate_grounded_answer",
            status="skipped",
            detail="用户只要求检索原文，本次未调用模型。",
        ))
        return AgentResponse(
            question=request.question,
            insufficient=False,
            items=verified_items,
            total_candidates=total_candidates,
            intent=intent,
            route="retrieve_only",
            steps=steps,
        )

    answer_response = _answer_with_evidence(
        request.question,
        verified_items,
        total_candidates,
        http_request.app.state.settings,
        answer_mode=intent,
    )
    steps.append(AgentStepRecord(
        tool="generate_grounded_answer",
        status="done",
        detail="模型已根据检索证据生成回答。" if not answer_response.insufficient else "模型判断现有证据不足。",
    ))
    if answer_response.insufficient:
        citation_status = "done"
        citation_detail = "模型判断证据不足，没有给出结论。"
    elif answer_response.citations:
        citation_status = "done"
        citation_detail = f"保留 {len(answer_response.citations)} 条由本地证据映射的有效引用。"
    else:
        citation_status = "skipped"
        citation_detail = "没有有效引用，因此拒绝展示无引用回答。"
    steps.append(AgentStepRecord(
        tool="citation_validator",
        status=citation_status,
        detail=citation_detail,
    ))
    return AgentResponse(
        **answer_response.model_dump(),
        intent=intent,
        route="grounded_answer",
        steps=steps,
    )


@router.post("/compare", response_model=AgentResponse)
def compare_papers(request: ComparisonRequest, http_request: Request) -> AgentResponse:
    """Retrieve evidence from every selected paper before generating a comparison."""

    metadata_by_id = {
        item["paper_id"]: item
        for item in paper_store._all_metadata()
    }
    missing_papers = [paper_id for paper_id in request.paper_ids if paper_id not in metadata_by_id]
    if missing_papers:
        raise HTTPException(status_code=404, detail="所选论文不存在，请刷新论文库后重试。")

    count = len(request.paper_ids)
    # A small legacy limit must not silently exclude any selected paper.
    evidence_budget = max(request.limit, count)
    base_limit, remainder = divmod(evidence_budget, count)
    per_paper: list[list[RetrievalEvidenceRecord]] = []
    total_candidates = 0
    for index, paper_id in enumerate(request.paper_ids):
        paper_limit = max(1, base_limit + (1 if index < remainder else 0))
        evidence, candidate_count = search_evidence(
            _comparison_query_for_paper(request.question, metadata_by_id[paper_id]),
            paper_ids=[paper_id],
            limit=paper_limit,
            relax_query_coverage=True,
        )
        per_paper.append(evidence)
        total_candidates += candidate_count

    # Interleave sources so one paper does not dominate the prompt or the UI.
    items = [
        group[index]
        for index in range(max((len(group) for group in per_paper), default=0))
        for group in per_paper
        if index < len(group)
    ]
    covered_papers = {
        evidence.source.paper_id
        for group in per_paper
        for evidence in group
    }
    steps = [
        AgentStepRecord(
            tool="intent_router",
            status="done",
            detail="识别为多论文比较问题。",
        ),
        AgentStepRecord(
            tool="tool_selector",
            status="done",
            detail=f"分别检索用户选择的 {count} 篇论文，避免单篇文献挤占全部证据。",
        ),
        AgentStepRecord(
            tool="retrieve_evidence",
            status="done",
            detail="；".join(
                f"{metadata_by_id[paper_id].get('title') or metadata_by_id[paper_id]['filename']}：{len(evidence)} 条"
                for paper_id, evidence in zip(request.paper_ids, per_paper)
            ),
        ),
    ]
    if len(covered_papers) != count:
        steps.append(AgentStepRecord(
            tool="evidence_gate",
            status="skipped",
            detail="至少一篇所选论文没有找到可用证据，停止生成，避免把缺失来源误写成对比结论。",
        ))
        return AgentResponse(
            question=request.question,
            insufficient=True,
            items=items,
            total_candidates=total_candidates,
            intent="comparison",
            route="grounded_answer",
            steps=steps,
        )

    steps.append(AgentStepRecord(
        tool="evidence_gate",
        status="done",
        detail=f"所有 {count} 篇所选论文均有原文片段和有效页码。",
    ))
    answer_response = _answer_with_evidence(
        request.question,
        items,
        total_candidates,
        http_request.app.state.settings,
        answer_mode="comparison",
        required_paper_ids=set(request.paper_ids),
    )
    steps.extend([
        AgentStepRecord(
            tool="generate_grounded_answer",
            status="done",
            detail="模型已根据各篇论文的独立证据生成比较回答。" if not answer_response.insufficient else "模型判断现有证据不足。",
        ),
        AgentStepRecord(
            tool="citation_validator",
            status="done" if answer_response.insufficient or answer_response.citations else "skipped",
            detail=(
                f"保留 {len(answer_response.citations)} 条有效引用，引用均映射到所选论文。"
                if answer_response.citations
                else "模型判断证据不足，没有给出结论。" if answer_response.insufficient
                else "没有有效引用，因此拒绝展示无引用回答。"
            ),
        ),
    ])
    return AgentResponse(
        **answer_response.model_dump(),
        intent="comparison",
        route="grounded_answer",
        steps=steps,
    )


@router.post("/comparison-map")
def comparison_map(request: ComparisonMapRequest) -> dict:
    """Retrieve bounded evidence independently for each paper and selected dimension."""

    metadata_by_id = {
        item["paper_id"]: item
        for item in paper_store._all_metadata()
    }
    if any(paper_id not in metadata_by_id for paper_id in request.paper_ids):
        raise HTTPException(status_code=404, detail="所选论文不存在，请刷新论文库后重试。")

    papers = [
        {
            "paper_id": paper_id,
            "title": metadata_by_id[paper_id].get("title") or metadata_by_id[paper_id]["filename"],
            "filename": metadata_by_id[paper_id]["filename"],
            "version_label": metadata_by_id[paper_id].get("version_label"),
        }
        for paper_id in request.paper_ids
    ]
    dimensions = []
    for dimension_id in request.dimension_ids:
        definition = COMPARISON_DIMENSIONS[dimension_id]
        entries = []
        for paper in papers:
            evidence, _ = search_evidence(
                definition["query"],
                paper_ids=[paper["paper_id"]],
                limit=3,
                relax_query_coverage=True,
            )
            entries.append({
                "paper_id": paper["paper_id"],
                "count": len(evidence),
                "evidence": [item.model_dump() for item in evidence],
            })
        dimensions.append({
            "id": dimension_id,
            "label": definition["label"],
            "papers": entries,
        })
    return {
        "papers": papers,
        "dimensions": dimensions,
        "max_evidence_per_paper": 3,
        "notice": "覆盖度表示本地检索到的相关原文段落数，不代表论文质量或研究方向相关性评分。所有判断需回到原文核对。",
    }


@router.post("/comparison-relevance")
def comparison_relevance(request: ComparisonRelevanceRequest) -> dict:
    """Show explainable title/abstract overlap before a multi-paper comparison."""

    metadata_by_id = {item["paper_id"]: item for item in paper_store._all_metadata()}
    if any(paper_id not in metadata_by_id for paper_id in request.paper_ids):
        raise HTTPException(status_code=404, detail="所选论文不存在，请刷新论文库后重试。")

    documents: dict[str, Counter[str]] = {}
    for paper_id in request.paper_ids:
        paper = metadata_by_id[paper_id]
        terms = tokenize(" ".join((paper.get("title") or "", paper.get("abstract") or "")))
        documents[paper_id] = Counter(
            term for term in terms
            if len(term) >= 2 and term not in RELEVANCE_GENERIC_TERMS
        )

    document_frequency = Counter(
        term for term_set in (set(terms) for terms in documents.values()) for term in term_set
    )
    total_documents = len(documents)
    idf = {
        term: math.log((total_documents + 1) / (frequency + 1)) + 1
        for term, frequency in document_frequency.items()
    }
    vectors = {
        paper_id: {term: count * idf[term] for term, count in terms.items()}
        for paper_id, terms in documents.items()
    }

    pairs = []
    ids = request.paper_ids
    for left_index, left_id in enumerate(ids):
        left = vectors[left_id]
        left_norm = math.sqrt(sum(value * value for value in left.values()))
        for right_id in ids[left_index + 1:]:
            right = vectors[right_id]
            right_norm = math.sqrt(sum(value * value for value in right.values()))
            shared = set(left) & set(right)
            dot_product = sum(left[term] * right[term] for term in shared)
            similarity = dot_product / (left_norm * right_norm) if left_norm and right_norm else 0.0
            ordered_terms = sorted(shared, key=lambda term: left[term] * right[term], reverse=True)[:8]
            pairs.append({
                "left_paper_id": left_id,
                "left_title": metadata_by_id[left_id].get("title") or metadata_by_id[left_id]["filename"],
                "right_paper_id": right_id,
                "right_title": metadata_by_id[right_id].get("title") or metadata_by_id[right_id]["filename"],
                "similarity": round(similarity, 4),
                "shared_keywords": ordered_terms,
                "related": len(shared) >= 2,
            })
    return {
        "method": "标题与摘要关键词 TF-IDF 余弦相似度",
        "threshold": "每组至少共享 2 个关键词，才开放多篇对比。",
        "pairs": pairs,
        "all_related": all(pair["related"] for pair in pairs),
    }
