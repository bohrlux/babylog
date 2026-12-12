// Command check-go-dead-exports 扫描 backend/internal 下的导出符号、导出 Go Doc 与未读内部结构体字段：
//  1. 拦截全仓（含测试与各构建标签文件）零引用的导出函数、方法、类型、常量与变量（补齐 staticcheck U1000 仅查未导出符号的盲区）；
//  2. 拦截 backend/internal 下仅被同包引用的导出顶层函数，防止无跨包调用方的内部助手泄漏为导出 API；
//  3. 校验导出声明与包注释中的同包 Go Doc `[Symbol]` 链接均指向本包真实存在的导出符号，防止改名或收敛导出面后留下失效文档链接；
//  4. 拦截 backend/internal 下只写未读的未导出结构体字段（补齐 staticcheck U1000 将赋值视作已使用的盲区）。
package main

import (
	"fmt"
	"go/ast"
	"go/doc/comment"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// standardInterfaceMethods 为 Go 标准库、GORM 与 HTTP 接口约定的常见方法名，
// 可能经由接口动态派发或反射调用，不计入静态未引用误报。
var standardInterfaceMethods = map[string]bool{
	"BeforeCreate":  true, // GORM在创建事务内通过钩子接口动态派发。
	"Close":         true,
	"Error":         true,
	"MarshalJSON":   true,
	"Scan":          true,
	"ServeHTTP":     true,
	"String":        true,
	"TableName":     true,
	"UnmarshalJSON": true,
	"Unwrap":        true,
	"Value":         true,
}

// goPredeclaredIdents 为 Go 语言预声明类型、常量与内置函数名，允许出现在 Go Doc 链接中。
var goPredeclaredIdents = map[string]bool{
	"any": true, "append": true, "bool": true, "byte": true, "cap": true,
	"clear": true, "close": true, "comparable": true, "complex": true,
	"complex64": true, "complex128": true, "copy": true, "delete": true,
	"error": true, "false": true, "float32": true, "float64": true,
	"imag": true, "int": true, "int8": true, "int16": true, "int32": true,
	"int64": true, "iota": true, "len": true, "make": true, "max": true,
	"min": true, "new": true, "nil": true, "panic": true, "print": true,
	"println": true, "real": true, "recover": true, "rune": true,
	"string": true, "true": true, "uint": true, "uint8": true, "uint16": true,
	"uint32": true, "uint64": true, "uintptr": true,
}

type exportedDecl struct {
	kind   string
	pkg    string
	pkgDir string
	pkgKey string
	name   string
	pos    string
	reason string
}

type exportedDocEntry struct {
	pkgDir string
	pkg    string
	owner  string
	pos    string
	text   string
}

type brokenDocLink struct {
	pos    string
	owner  string
	target string
}

type unreadStructField struct {
	pos        string
	pkg        string
	pkgDir     string
	structName string
	fieldName  string
}

type scanResult struct {
	deadExports        []exportedDecl
	internalOnly       []exportedDecl
	brokenDocLinks     []brokenDocLink
	unreadStructFields []unreadStructField
}

func receiverTypeName(expr ast.Expr) string {
	switch t := expr.(type) {
	case *ast.Ident:
		return t.Name
	case *ast.StarExpr:
		return receiverTypeName(t.X)
	case *ast.IndexExpr:
		return receiverTypeName(t.X)
	case *ast.IndexListExpr:
		return receiverTypeName(t.X)
	default:
		return ""
	}
}

// plainBracketRefRe 匹配 Go Doc 段落纯文本中形如 `[unexported]` 或 `[*unexported]` 的方括号引用（排除紧邻标识符的泛型下标如 `slice[string]`）。
var plainBracketRefRe = regexp.MustCompile(`(?:^|[^A-Za-z0-9_])\[\*?([a-z][A-Za-z0-9_]*)\]`)

func collectDocItems(doc *comment.Doc) ([]*comment.DocLink, []string) {
	var links []*comment.DocLink
	var plains []string
	var walkTexts func(texts []comment.Text)
	walkTexts = func(texts []comment.Text) {
		for _, t := range texts {
			switch v := t.(type) {
			case *comment.DocLink:
				links = append(links, v)
			case comment.Plain:
				plains = append(plains, string(v))
			}
		}
	}
	for _, block := range doc.Content {
		switch b := block.(type) {
		case *comment.Paragraph:
			walkTexts(b.Text)
		case *comment.Heading:
			walkTexts(b.Text)
		case *comment.List:
			for _, item := range b.Items {
				for _, sub := range item.Content {
					if p, ok := sub.(*comment.Paragraph); ok {
						walkTexts(p.Text)
					}
				}
			}
		}
	}
	return links, plains
}

func isAllUpperASCII(s string) bool {
	if len(s) < 2 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_') {
			return false
		}
	}
	return true
}

func scanBackend(backendRoot string) (scanResult, error) {
	fset := token.NewFileSet()
	internalRoot := filepath.Join(backendRoot, "internal")

	var decls []exportedDecl
	var docEntries []exportedDocEntry
	var unexportedFields []unreadStructField
	identUses := map[string]int{}
	selectorUses := map[string]int{}
	// selectorPkgKeys[name] 记录通过选择器引用 name 的包键（目录:包名），用于判断导出顶层函数是否存在跨包调用。
	selectorPkgKeys := map[string]map[string]bool{}
	// pkgFieldReads[pkgDir][fieldName] 记录包内（含同目录测试文件）所有非纯写入上下文的字段读取，用于识别只写未读的未导出结构体字段。
	pkgFieldReads := map[string]map[string]bool{}
	// pkgExportedTop[pkgDir][name] 记录包内所有非测试导出顶层符号。
	pkgExportedTop := map[string]map[string]bool{}
	// pkgUnexportedTop[pkgDir][name] 记录包内所有非测试未导出顶层符号，用于捕获收敛导出面后遗留在导出注释中的 `[unexported]` 断链。
	pkgUnexportedTop := map[string]map[string]bool{}
	// pkgExportedMembers[pkgDir][typeName][memberName] 记录导出类型的导出方法与导出字段。
	pkgExportedMembers := map[string]map[string]map[string]bool{}

	markFieldRead := func(pkgDir, name string) {
		if pkgFieldReads[pkgDir] == nil {
			pkgFieldReads[pkgDir] = map[string]bool{}
		}
		pkgFieldReads[pkgDir][name] = true
	}

	addTopExport := func(pkgDir, name string) {
		if pkgExportedTop[pkgDir] == nil {
			pkgExportedTop[pkgDir] = map[string]bool{}
		}
		pkgExportedTop[pkgDir][name] = true
	}
	addTopUnexported := func(pkgDir, name string) {
		if pkgUnexportedTop[pkgDir] == nil {
			pkgUnexportedTop[pkgDir] = map[string]bool{}
		}
		pkgUnexportedTop[pkgDir][name] = true
	}
	addMemberExport := func(pkgDir, typeName, memberName string) {
		if pkgExportedMembers[pkgDir] == nil {
			pkgExportedMembers[pkgDir] = map[string]map[string]bool{}
		}
		if pkgExportedMembers[pkgDir][typeName] == nil {
			pkgExportedMembers[pkgDir][typeName] = map[string]bool{}
		}
		pkgExportedMembers[pkgDir][typeName][memberName] = true
	}

	err := filepath.WalkDir(backendRoot, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(path, ".go") {
			return walkErr
		}
		file, parseErr := parser.ParseFile(fset, path, nil, parser.ParseComments)
		if parseErr != nil {
			return fmt.Errorf("parse %s: %w", path, parseErr)
		}

		fileDir := filepath.Clean(filepath.Dir(path))
		pkgKey := fileDir + ":" + file.Name.Name

		// 收集本文件内全部标识符、选择器引用以及字段写入节点集合（用于区分只写未读字段）。
		writeOnlySelectors := map[*ast.SelectorExpr]bool{}
		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.AssignStmt:
				for _, lhs := range node.Lhs {
					switch target := lhs.(type) {
					case *ast.SelectorExpr:
						// 直接对字段赋值（x.f = v 或 x.f += v）记作写入，不计入读取。
						writeOnlySelectors[target] = true
					case *ast.IndexExpr:
						// 对结构体 map/slice 字段下标赋值（x.f[k] = v）仅向容器写入，不计入字段读取。
						if sel, ok := target.X.(*ast.SelectorExpr); ok {
							writeOnlySelectors[sel] = true
						}
					}
				}
			case *ast.IncDecStmt:
				if sel, ok := node.X.(*ast.SelectorExpr); ok {
					writeOnlySelectors[sel] = true
				}
			}
			return true
		})

		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.SelectorExpr:
				selectorUses[node.Sel.Name]++
				if selectorPkgKeys[node.Sel.Name] == nil {
					selectorPkgKeys[node.Sel.Name] = map[string]bool{}
				}
				selectorPkgKeys[node.Sel.Name][pkgKey] = true
				if !writeOnlySelectors[node] && !ast.IsExported(node.Sel.Name) {
					markFieldRead(fileDir, node.Sel.Name)
				}
			case *ast.Ident:
				identUses[node.Name]++
			}
			return true
		})

		relToInternal, relErr := filepath.Rel(internalRoot, path)
		if relErr != nil || strings.HasPrefix(relToInternal, "..") || strings.HasSuffix(path, "_test.go") {
			return nil
		}

		relPath, _ := filepath.Rel(backendRoot, path)
		slashRel := filepath.ToSlash(relPath)

		// 收集包内所有具名结构体（含顶层与函数局部定义）的未导出字段，供后续核验是否存在读取点。
		ast.Inspect(file, func(n ast.Node) bool {
			ts, ok := n.(*ast.TypeSpec)
			if !ok {
				return true
			}
			st, ok := ts.Type.(*ast.StructType)
			if !ok || st.Fields == nil {
				return true
			}
			for _, field := range st.Fields.List {
				if field.Tag != nil {
					continue
				}
				for _, fn := range field.Names {
					if fn.IsExported() || fn.Name == "_" {
						continue
					}
					pos := fset.Position(fn.Pos())
					unexportedFields = append(unexportedFields, unreadStructField{
						pos:        fmt.Sprintf("%s:%d", slashRel, pos.Line),
						pkg:        file.Name.Name,
						pkgDir:     fileDir,
						structName: ts.Name.Name,
						fieldName:  fn.Name,
					})
				}
			}
			return true
		})

		if file.Doc != nil {
			pos := fset.Position(file.Doc.Pos())
			docEntries = append(docEntries, exportedDocEntry{
				pkgDir: fileDir,
				pkg:    file.Name.Name,
				owner:  "package " + file.Name.Name,
				pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
				text:   file.Doc.Text(),
			})
		}

		for _, decl := range file.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if !d.Name.IsExported() {
					if d.Recv == nil && d.Name.Name != "init" {
						addTopUnexported(fileDir, d.Name.Name)
					}
					continue
				}
				if d.Recv != nil {
					recvName := receiverTypeName(d.Recv.List[0].Type)
					if ast.IsExported(recvName) {
						addMemberExport(fileDir, recvName, d.Name.Name)
						if d.Doc != nil {
							pos := fset.Position(d.Doc.Pos())
							docEntries = append(docEntries, exportedDocEntry{
								pkgDir: fileDir,
								pkg:    file.Name.Name,
								owner:  recvName + "." + d.Name.Name,
								pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
								text:   d.Doc.Text(),
							})
						}
					}
					if standardInterfaceMethods[d.Name.Name] {
						continue
					}
				} else {
					addTopExport(fileDir, d.Name.Name)
					if d.Doc != nil {
						pos := fset.Position(d.Doc.Pos())
						docEntries = append(docEntries, exportedDocEntry{
							pkgDir: fileDir,
							pkg:    file.Name.Name,
							owner:  d.Name.Name,
							pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
							text:   d.Doc.Text(),
						})
					}
				}
				kind := "func"
				if d.Recv != nil {
					kind = "method"
				}
				pos := fset.Position(d.Pos())
				decls = append(decls, exportedDecl{
					kind:   kind,
					pkg:    file.Name.Name,
					pkgDir: fileDir,
					pkgKey: pkgKey,
					name:   d.Name.Name,
					pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
				})
			case *ast.GenDecl:
				switch d.Tok {
				case token.TYPE:
					for _, spec := range d.Specs {
						ts, ok := spec.(*ast.TypeSpec)
						if !ok {
							continue
						}
						if !ts.Name.IsExported() {
							addTopUnexported(fileDir, ts.Name.Name)
							continue
						}
						addTopExport(fileDir, ts.Name.Name)
						if st, ok := ts.Type.(*ast.StructType); ok && st.Fields != nil {
							for _, field := range st.Fields.List {
								for _, fn := range field.Names {
									if fn.IsExported() {
										addMemberExport(fileDir, ts.Name.Name, fn.Name)
									}
								}
							}
						}
						docGroup := ts.Doc
						if docGroup == nil && len(d.Specs) == 1 {
							docGroup = d.Doc
						}
						if docGroup != nil {
							pos := fset.Position(docGroup.Pos())
							docEntries = append(docEntries, exportedDocEntry{
								pkgDir: fileDir,
								pkg:    file.Name.Name,
								owner:  ts.Name.Name,
								pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
								text:   docGroup.Text(),
							})
						}
						pos := fset.Position(ts.Pos())
						decls = append(decls, exportedDecl{
							kind:   "type",
							pkg:    file.Name.Name,
							pkgDir: fileDir,
							pkgKey: pkgKey,
							name:   ts.Name.Name,
							pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
						})
					}
				case token.CONST, token.VAR:
					kind := "const"
					if d.Tok == token.VAR {
						kind = "var"
					}
					hasExportedSpec := false
					for _, spec := range d.Specs {
						vs, ok := spec.(*ast.ValueSpec)
						if !ok {
							continue
						}
						for _, nameIdent := range vs.Names {
							if !nameIdent.IsExported() {
								if nameIdent.Name != "_" {
									addTopUnexported(fileDir, nameIdent.Name)
								}
								continue
							}
							hasExportedSpec = true
							addTopExport(fileDir, nameIdent.Name)
							pos := fset.Position(nameIdent.Pos())
							decls = append(decls, exportedDecl{
								kind:   kind,
								pkg:    file.Name.Name,
								pkgDir: fileDir,
								pkgKey: pkgKey,
								name:   nameIdent.Name,
								pos:    fmt.Sprintf("%s:%d", slashRel, pos.Line),
							})
							if vs.Doc != nil {
								docPos := fset.Position(vs.Doc.Pos())
								docEntries = append(docEntries, exportedDocEntry{
									pkgDir: fileDir,
									pkg:    file.Name.Name,
									owner:  nameIdent.Name,
									pos:    fmt.Sprintf("%s:%d", slashRel, docPos.Line),
									text:   vs.Doc.Text(),
								})
							}
						}
					}
					if hasExportedSpec && d.Doc != nil {
						docPos := fset.Position(d.Doc.Pos())
						docEntries = append(docEntries, exportedDocEntry{
							pkgDir: fileDir,
							pkg:    file.Name.Name,
							owner:  kind + " block",
							pos:    fmt.Sprintf("%s:%d", slashRel, docPos.Line),
							text:   d.Doc.Text(),
						})
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return scanResult{}, err
	}

	// 统计同名顶层声明次数，确保同一名称在多包声明时精确扣除声明节点本身。
	topDeclCounts := map[string]int{}
	for _, d := range decls {
		if d.kind != "method" {
			topDeclCounts[d.name]++
		}
	}

	var res scanResult
	for _, d := range decls {
		if d.kind == "method" {
			if selectorUses[d.name] == 0 {
				res.deadExports = append(res.deadExports, d)
			}
			continue
		}
		// 顶层导出函数、类型、常量或变量：总 Ident 计数扣除自身声明节点后为 0 即全仓零引用。
		if identUses[d.name]-topDeclCounts[d.name] <= 0 {
			res.deadExports = append(res.deadExports, d)
			continue
		}
		// 导出顶层函数还须具备至少一处跨包选择器引用（排除 integration 测试辅助包）。
		if d.kind == "func" && d.pkg != "integration" {
			hasExternalUse := false
			for key := range selectorPkgKeys[d.name] {
				if key != d.pkgKey {
					hasExternalUse = true
					break
				}
			}
			if !hasExternalUse {
				d.reason = "only referenced inside its own package"
				res.internalOnly = append(res.internalOnly, d)
			}
		}
	}

	// 校验所有导出声明与包注释中的同包 Go Doc `[Symbol]` 链接均指向本包真实存在的导出符号。
	docParser := comment.Parser{
		LookupSym: func(recv, name string) bool {
			return name != ""
		},
	}
	for _, entry := range docEntries {
		parsed := docParser.Parse(entry.text)
		docLinks, plainTexts := collectDocItems(parsed)
		for _, dl := range docLinks {
			if dl.ImportPath != "" {
				continue
			}
			if dl.Recv != "" {
				if !pkgExportedTop[entry.pkgDir][dl.Recv] || !pkgExportedMembers[entry.pkgDir][dl.Recv][dl.Name] {
					res.brokenDocLinks = append(res.brokenDocLinks, brokenDocLink{
						pos:    entry.pos,
						owner:  entry.owner,
						target: fmt.Sprintf("[%s.%s]", dl.Recv, dl.Name),
					})
				}
				continue
			}
			if goPredeclaredIdents[dl.Name] || isAllUpperASCII(dl.Name) {
				continue
			}
			if !pkgExportedTop[entry.pkgDir][dl.Name] {
				res.brokenDocLinks = append(res.brokenDocLinks, brokenDocLink{
					pos:    entry.pos,
					owner:  entry.owner,
					target: fmt.Sprintf("[%s]", dl.Name),
				})
			}
		}
		for _, plain := range plainTexts {
			for _, m := range plainBracketRefRe.FindAllStringSubmatch(plain, -1) {
				sym := m[1]
				if pkgUnexportedTop[entry.pkgDir][sym] {
					res.brokenDocLinks = append(res.brokenDocLinks, brokenDocLink{
						pos:    entry.pos,
						owner:  entry.owner,
						target: fmt.Sprintf("[%s]", sym),
					})
				}
			}
		}
	}

	for _, f := range unexportedFields {
		if !pkgFieldReads[f.pkgDir][f.fieldName] {
			res.unreadStructFields = append(res.unreadStructFields, f)
		}
	}

	slices.SortFunc(res.deadExports, func(a, b exportedDecl) int {
		return strings.Compare(a.pos, b.pos)
	})
	slices.SortFunc(res.internalOnly, func(a, b exportedDecl) int {
		return strings.Compare(a.pos, b.pos)
	})
	slices.SortFunc(res.brokenDocLinks, func(a, b brokenDocLink) int {
		if cmp := strings.Compare(a.pos, b.pos); cmp != 0 {
			return cmp
		}
		return strings.Compare(a.target, b.target)
	})
	slices.SortFunc(res.unreadStructFields, func(a, b unreadStructField) int {
		return strings.Compare(a.pos, b.pos)
	})
	return res, nil
}

func runSelfTest() error {
	tmpDir, err := os.MkdirTemp("", "check-go-dead-exports-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()

	files := map[string]string{
		"internal/demo/demo.go": `// Package demo 演示导出符号与 [UsedFunc] 及 [Store.UsedMethod] 链接校验。
package demo

const (
	UsedConst = 1
	DeadConst = 2
)

var DeadVar = "unused"

type Store struct {
	VisibleField string
}
type UsedType struct{}
type DeadType struct{}
func (Store) TableName() string { return "demo" }

// UsedMethod 演示有效链接 [UsedConst]、[Store.VisibleField]、空数组 [] 与失效链接 [unexportedHelper]。
func (s *Store) UsedMethod() { _ = UsedConst; InternalOnlyFunc() }
func (s *Store) DeadMethod() {}

// UsedFunc 演示指向不存在成员的失效链接 [Store.MissingMethod] 以及局部结构体只写未读字段检测。
func UsedFunc() {
	unexportedHelper()
	type localMeta struct {
		readVal     int
		writeOnly   int
		writeMap    map[string]struct{}
		readMap     map[string]struct{}
	}
	m := localMeta{
		readVal:  1,
		writeMap: map[string]struct{}{},
		readMap:  map[string]struct{}{},
	}
	m.writeOnly = 2
	m.writeOnly++
	m.writeMap["a"] = struct{}{}
	m.readMap["b"] = struct{}{}
	_ = m.readVal + len(m.readMap)
}
func DeadFunc() {}
func InternalOnlyFunc() {}
func unexportedHelper() {}
`,
		"cmd/app/main.go": `package main
import "example/internal/demo"
func main() {
	var s demo.Store
	var _ demo.UsedType
	s.UsedMethod()
	demo.UsedFunc()
}
`,
	}
	for rel, content := range files {
		full := filepath.Join(tmpDir, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
			return err
		}
	}

	res, err := scanBackend(tmpDir)
	if err != nil {
		return err
	}
	var gotDead []string
	for _, d := range res.deadExports {
		gotDead = append(gotDead, d.kind+":"+d.name)
	}
	slices.Sort(gotDead)
	wantDead := []string{"const:DeadConst", "func:DeadFunc", "method:DeadMethod", "type:DeadType", "var:DeadVar"}
	if !slices.Equal(gotDead, wantDead) {
		return fmt.Errorf("self-test deadExports mismatch: got %v, want %v", gotDead, wantDead)
	}

	var gotInternal []string
	for _, d := range res.internalOnly {
		gotInternal = append(gotInternal, d.kind+":"+d.name)
	}
	wantInternal := []string{"func:InternalOnlyFunc"}
	if !slices.Equal(gotInternal, wantInternal) {
		return fmt.Errorf("self-test internalOnly mismatch: got %v, want %v", gotInternal, wantInternal)
	}

	var gotBroken []string
	for _, b := range res.brokenDocLinks {
		gotBroken = append(gotBroken, b.owner+"->"+b.target)
	}
	slices.Sort(gotBroken)
	wantBroken := []string{"Store.UsedMethod->[unexportedHelper]", "UsedFunc->[Store.MissingMethod]"}
	if !slices.Equal(gotBroken, wantBroken) {
		return fmt.Errorf("self-test brokenDocLinks mismatch: got %v, want %v", gotBroken, wantBroken)
	}

	var gotUnread []string
	for _, f := range res.unreadStructFields {
		gotUnread = append(gotUnread, f.structName+"."+f.fieldName)
	}
	slices.Sort(gotUnread)
	wantUnread := []string{"localMeta.writeMap", "localMeta.writeOnly"}
	if !slices.Equal(gotUnread, wantUnread) {
		return fmt.Errorf("self-test unreadStructFields mismatch: got %v, want %v", gotUnread, wantUnread)
	}
	return nil
}

func main() {
	if len(os.Args) > 1 && os.Args[1] == "--self-test" {
		if err := runSelfTest(); err != nil {
			fmt.Fprintf(os.Stderr, "check-go-dead-exports self-test failed: %v\n", err)
			os.Exit(1)
		}
		return
	}

	backendRoot := "."
	if len(os.Args) > 1 {
		backendRoot = os.Args[1]
	}
	res, err := scanBackend(backendRoot)
	if err != nil {
		fmt.Fprintf(os.Stderr, "check-go-dead-exports error: %v\n", err)
		os.Exit(1)
	}
	failed := false
	if len(res.deadExports) > 0 {
		failed = true
		fmt.Fprintln(os.Stderr, "Found unreferenced exported Go symbols in backend/internal/ (delete or unexport):")
		for _, d := range res.deadExports {
			fmt.Fprintf(os.Stderr, "  %s - %s %s.%s\n", d.pos, d.kind, d.pkg, d.name)
		}
	}
	if len(res.internalOnly) > 0 {
		failed = true
		fmt.Fprintln(os.Stderr, "Found exported Go functions in backend/internal/ with no external-package callers (unexport them):")
		for _, d := range res.internalOnly {
			fmt.Fprintf(os.Stderr, "  %s - %s %s.%s\n", d.pos, d.kind, d.pkg, d.name)
		}
	}
	if len(res.brokenDocLinks) > 0 {
		failed = true
		fmt.Fprintln(os.Stderr, "Found broken Go Doc [Symbol] links in exported comments (update or remove brackets):")
		for _, b := range res.brokenDocLinks {
			fmt.Fprintf(os.Stderr, "  %s - %s references %s\n", b.pos, b.owner, b.target)
		}
	}
	if len(res.unreadStructFields) > 0 {
		failed = true
		fmt.Fprintln(os.Stderr, "Found write-only / unread unexported Go struct fields in backend/internal/ (delete dead fields):")
		for _, f := range res.unreadStructFields {
			fmt.Fprintf(os.Stderr, "  %s - %s.%s.%s\n", f.pos, f.pkg, f.structName, f.fieldName)
		}
	}
	if failed {
		os.Exit(1)
	}
}
