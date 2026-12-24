from app.document_analysis import source


def test_source_supports_legacy_metadata_without_work_id():
    """Old imports still produce usable evidence sources for page analysis."""
    metadata = {
        "paper_id": "legacy-paper",
        "version_label": "v1",
    }

    result = source(metadata, 3, [10, 20, 30, 40])

    assert result == {
        "paper_id": "legacy-paper",
        "work_id": "legacy-paper",
        "version_label": "v1",
        "page_start": 3,
        "page_end": 3,
        "bbox": [10, 20, 30, 40],
    }


def test_source_supports_legacy_metadata_with_empty_work_id():
    metadata = {"paper_id": "legacy-paper", "work_id": None}

    result = source(metadata, 1)

    assert result["work_id"] == "legacy-paper"
