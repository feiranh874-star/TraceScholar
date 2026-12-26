from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def test_home_serves_chinese_workspace():
    response = client.get("/")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "科研工作台" in response.text
    assert "可信科研助手" in response.text
    # Research tools are mounted directly from the shared navigation module.
    navigation = client.get("/assets/tools-nav.js")
    assert navigation.status_code == 200
    assert "证据检索" in navigation.text
    assert "论文对比分析" in navigation.text
    assert "文献综述" in navigation.text
    assert "批量翻译" in navigation.text
    assert "实验数据绘图" in navigation.text
    assert "researchForm" in response.text
    assert "researchAnswer" in response.text
    assert "answerResult" in response.text
    assert "查看助手执行步骤" in response.text
    assert "智能体回答" in response.text
    assert "多篇比较" in response.text
    assert "researchCompare" in response.text


def test_frontend_assets_are_available():
    stylesheet = client.get("/assets/app.css")
    script = client.get("/assets/app.js")

    assert stylesheet.status_code == 200
    assert stylesheet.headers["content-type"].startswith("text/css")
    assert script.status_code == 200
    assert "javascript" in script.headers["content-type"]
    assert "/api/research/agent" in script.text


def test_notes_word_exporter_is_bundled_locally():
    page = client.get("/notes")
    exporter = client.get("/assets/vendor/notes/docx.umd.js")
    assert page.status_code == 200
    assert 'data-export-format="pdf"' in page.text
    assert 'data-export-format="md"' in page.text
    assert 'data-export-format="docx"' in page.text
    assert exporter.status_code == 200
    assert "javascript" in exporter.headers["content-type"]


def test_writing_workspace_and_word_exporter_are_available():
    page = client.get('/writing')
    exporter = client.get('/assets/vendor/notes/docx.umd.js')
    assert page.status_code == 200
    assert 'id="referencePaperSelect"' in page.text
    assert 'id="paperEditor"' in page.text
    assert 'id="bibliographyPage"' in page.text
    assert '导出 Word' in page.text
    assert exporter.status_code == 200


def test_developer_docs_remain_available():
    docs = client.get("/docs")
    openapi = client.get("/openapi.json")

    assert docs.status_code == 200
    assert openapi.status_code == 200
    assert "/" not in openapi.json()["paths"]
    assert "/api/papers" in openapi.json()["paths"]
    assert "/api/research/retrieve" in openapi.json()["paths"]
    assert "/api/research/answer" in openapi.json()["paths"]
    assert "/api/research/agent" in openapi.json()["paths"]
    assert "/api/research/compare" in openapi.json()["paths"]


def test_unknown_api_path_keeps_json_404():
    response = client.get("/api/not-found")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"detail": "Not Found"}


def test_reader_has_dedicated_refreshable_page_and_assets():
    response = client.get('/reader/00000000-0000-0000-0000-000000000001?page=4')
    assert response.status_code == 200
    assert '适应整页' in response.text and '返回论文库' in response.text
    assert 'reader-canvas' in response.text and 'drawer-backdrop' not in response.text
    assert client.get('/assets/reader.js').status_code == 200
    assert client.get('/assets/reader.css').status_code == 200
    assert 'paperDrawer' not in client.get('/').text
    assert client.get('/reader/not-a-uuid').status_code == 422
    assert '高频术语' in response.text
    assert 'loadFrequentTerms' in response.text


def test_guided_paper_comparison_has_a_dedicated_sidebar_page_and_api():
    page = client.get('/compare')
    tools_nav = client.get('/assets/tools-nav.js')
    api = client.get('/openapi.json').json()

    assert page.status_code == 200
    assert '论文对比分析' in page.text
    assert 'dimensionOptions' in page.text
    assert '证据链路' in page.text
    assert 'href="/compare"' not in tools_nav.text
    assert '/api/research/comparison-map' in api['paths']


def test_sidebar_pages_share_the_complete_navigation_and_mobile_toggle():
    for path in ['/workspace', '/discover', '/compare']:
        page = client.get(path)
        assert page.status_code == 200
        assert 'class="sidebar" id="sidebar"' in page.text
        assert 'data-sidebar-paper-count' in page.text
        assert 'data-sidebar-api-state' in page.text
        assert 'data-sidebar-mobile' in page.text
