# Histórico de versões · Funga Capixaba

A partir da versão 1.1.0, cada alteração entregue recebe um novo número (MAIOR.MENOR.CORREÇÃO). O número aparece na aba “Como citar”, em “O projeto” e no rodapé do painel.

## 1.5.6 · 22/12/2026

- Análises: as curvas de acumulação passam a explicar, abaixo do gráfico, quantos registros usam (só os com data e identificados até espécie) e por que chegam a um número menor que a riqueza observada (espécies que só têm registros sem data); os anos no eixo horizontal deixam de aparecer com separador de milhar (“1.880”, “2.026”).

## 1.5.5 · 18/12/2026

- Espécies já registradas para o ES: a ficha da espécie passa a mostrar a situação na lista Funga Capixaba (Fraga Jr. et al., 2023), com a referência e a família; o selo “ES ✗” da Funga do Brasil deixa de sugerir novo registro quando a espécie já consta nessa lista (aparece como “ES ✗ · lista 2023 ✓”); o cartão “Possíveis novos registros para o ES” não inclui mais essas espécies, e um novo cartão lista as já registradas para o estado cuja distribuição na Funga do Brasil ainda não inclui o ES. Corrigido também o CSV do cartão “Lista Funga Capixaba (2023): espécies sem registro no painel”, que saía vazio.

## 1.5.4 · 14/12/2026

- Amostras de DNA ambiental: a opção “Excluir amostras ambientais (DNA)” passa a vir ligada por padrão, porque cerca de 8 mil registros (um terço do total anterior de 22.692) são sequências de DNA de solo vindas de poucos locais e datas, que inflavam o número de registros, os anos e os meses. Para incluí-las, basta desmarcar a opção; a Metodologia explica o critério.

## 1.5.3 · 14/12/2026

- Total explicado: novo cartão “De onde vem o total” na Qualidade dos dados, com, para cada fonte, quantos registros estão na base e quantos saem em cada etapa (fora do ES, não-Fungi, nomes, DNA, duplicados) até o número exibido; o cartão “registros” passa a avisar quantos são amostras de DNA ambiental, que vêm de poucos locais e datas e sobem o total quando a opção de excluí-las está desligada.

## 1.5.2 · 13/12/2026

- Correções manuais de coordenadas: novo arquivo data/coordenadas-correcoes.json, em que se registra, por identificador do registro, a coordenada certa (ou “sem coordenadas”) e o motivo; a rotina aplica a correção antes dos testes do limite do ES, mostra o valor original e o motivo no alerta da ficha do registro e conta essas correções na Qualidade dos dados.

## 1.5.1 · 13/12/2026

- Coordenadas: a leitura dos dados do speciesLink deixa de transformar coordenada ausente em 0 ou NaN; coordenadas 0 viram “sem coordenadas”, com alerta; coordenadas cujo sinal negativo se perdeu na origem (latitude e longitude positivas, cerca de 900 registros) são corrigidas quando o ponto corrigido cai no ES, guardando o valor original no alerta; o limite do ES passa a usar o contorno do IBGE em qualidade intermediária, com tolerância de 5 km na costa e de 28 km para coordenadas obscurecidas do iNaturalist. O que continua fora do ES é descartado e listado em data/registros-descartados.csv.

## 1.5.0 · 13/12/2026

- Limite do Espírito Santo na própria base: a rotina testa a coordenada de cada registro contra o contorno do ES (IBGE) e o arquipélago de Trindade e Martim Vaz, descarta o que está fora e informa o que descartou (data/registros-descartados.csv, total no resumo e no status.json), para não haver dados fora do estado. Registros dentro do ES que declaram outro estado na origem são mantidos e recebem alerta na ficha do registro (mapa e lista) e na Qualidade dos dados.

## 1.4.5 · 13/12/2026

- Definições claras e escopo do ES: nova seção “Fontes e escopo” na Metodologia, com o que cada consulta traz e o recorte do Espírito Santo de cada fonte; a Flora e Funga do Brasil e o Outline são identificados como listas de referência (Brasil e mundial), com o número de espécies com ES; novo cartão com as espécies da lista Funga Capixaba (2023) que ainda não têm registro no painel; na rotina, o retângulo do GBIF deixa de trazer registros que declaram outro estado.

## 1.4.4 · 13/12/2026

- Funga do Brasil: o seletor deixa de parecer uma base de registros e passa a “Conferir nomes com a Flora e Funga do Brasil”, em Tratamento dos dados (a lista tem nomes, sem registros nem coordenadas, por isso não aparecia nada no painel e no mapa quando ela era a única marcada). Aviso claro quando nenhuma base de registros está marcada. Novo cartão e CSV com as espécies que a Funga do Brasil dá para o ES e que ainda não têm registro no painel.

## 1.4.3 · 12/12/2026

- Correções a partir da auditoria: o speciesLink às vezes traz o binômio inteiro no campo do epíteto, e o nome saía com o gênero repetido (“Aspergillus aspergillus niger”); a limpeza evita esses nomes duplicados. Além disso, a família do Outline passa a definir a ordem, a classe e o filo mesmo para gêneros que o Outline não lista, o que elimina famílias em duas ordens (Graphidaceae em Graphidales e Ostropales, Mycosphaerellaceae em Capnodiales e Mycosphaerellales).

## 1.4.2 · 12/12/2026

- Sinonímia pelo Index Fungorum: a rotina consulta o serviço web do Index Fungorum (campo CURRENT NAME, do Species Fungorum) para saber o nome atual de cada espécie, e o gênero atual decide a família no Outline of Fungi (por exemplo, Chiodecton sanguineum → Herpothallon sanguineum → Arthoniaceae). O GBIF completa quando o Index Fungorum não tem opinião taxonômica ou está fora do ar. Na primeira execução, todos os nomes são reclassificados.

## 1.4.1 · 12/12/2026

- Sinonímia: quando o GBIF trata o nome como sinônimo (por exemplo, Chiodecton sanguineum = Herpothallon sanguineum), o gênero atual do nome aceito decide a família no Outline of Fungi, e não o gênero do nome antigo; a rotina guarda o nome aceito em taxonomia.json (campo “aceitos”) e reclassifica todos os nomes uma vez, na primeira execução.

## 1.4.0 · 12/12/2026

- Classificação: filo, classe, ordem e família passam a seguir o Outline of Fungi completo (site outlineoffungi.org, consulta em 12/12/2026), com 19 filos, 83 classes, 320 ordens, 1.220 famílias e 10.691 gêneros. O gênero do nome define a família, a ordem, a classe e o filo, e os sinônimos do Outline viram o nome aceito (por exemplo, Lobariaceae = Peltigeraceae, Wiesneriomycetales = Tubeufiales, Candelariomycetes = Lichinomycetes). Novo script scripts/importar-outline.mjs para atualizar os arquivos do Outline a partir da página. A auditoria passa a listar os nomes cuja família mudou em relação ao GBIF.

## 1.3.2 · 12/12/2026

- Classificação: filo, classe e ordem passam a seguir o Outline of Fungi (Wijayawardene et al. 2022) de forma automática; quando a ordem ou a classe consta no Outline, vale a classificação dele, mesmo que o GBIF discorde (por exemplo, Mortierellales em Mortierellomycota, e não em Mucoromycota). Famílias e ordens ausentes do Outline continuam vindo do GBIF e aparecem na auditoria; as correções manuais valem por cima de tudo.

## 1.3.1 · 12/12/2026

- Taxonomia: as correções manuais passam a aceitar a chave “familias” (todos os taxa de uma família) e já trazem as primeiras correções da auditoria: Amauroderma → Ganodermataceae, Aspergillus → Aspergillaceae, Mycosphaerellaceae → ordem Mycosphaerellales, Mortierellaceae → filo Mortierellomycota e Flabellopora obovata (erro de grafia que caía em Bryozoa) → Polyporaceae. Novo script scripts/conferir-duplicados.mjs para conferir os duplicados entre fontes.

## 1.3.0 · 12/12/2026

- SiBBr removido: o servidor bloqueava as execuções do GitHub (HTTP 403), a fonte tinha só 55 registros e o erro era recorrente; a rotina deixa de consultá-lo, os registros antigos dele saem da base, e o painel, a metodologia e a citação deixam de mencioná-lo como fonte. O JABOT continua chegando pelo GBIF.

## 1.2.4 · 12/12/2026

- speciesLink: os registros chegavam sem data, coletor, epíteto da espécie e número de catálogo, porque a API usa nomes de campo em minúsculas (collector, species, yearcollected, catalognumber); a rotina passa a lê-los, e o log mostra os campos recebidos. A forma por polígono do GBIF (um retângulo que inclui trechos de MG, BA e RJ) só é usada quando as outras formas vêm muito incompletas. Na primeira execução, os registros do speciesLink aparecem como novos/removidos porque seus identificadores mudam.

## 1.2.3 · 12/12/2026

- Rotina semanal: o GBIF passa a consultar as três formas de recorte ao mesmo tempo (antes uma depois da outra, o que estourou o limite de 30 minutos do GitHub), cada fonte tem limite de 22 minutos (se travar, conta como falha e as outras ainda são salvas), o log mostra o tempo de cada fonte e o limite do fluxo subiu para 45 minutos.

## 1.2.2 · 12/12/2026

- GBIF: a rotina passa a consultar as três formas de recortar o Espírito Santo (divisão administrativa, polígono e texto do estado) e a ficar com a que trouxe mais registros, e retoma a lista quando a API a encerra antes do fim. Antes, uma forma que “funcionava” mas devolvia só uma parte (4.474 registros em vez de 13.223) derrubava a coleta do GBIF.

## 1.2.1 · 11/12/2026

- Verificação automática no GitHub: o fluxo “Verificar” passa a chamar o Node direto (node --test), sem depender do package.json.

## 1.2.0 · 11/12/2026

- Aplicativo instalável (PWA): manifesto, ícone e service worker; o painel abre mais rápido e funciona sem conexão com a última versão visitada.
- Duplicados entre fontes: o mesmo espécime de herbário que chega por mais de um caminho (por exemplo, o VIES pelo JABOT e pelo speciesLink) passa a ser reconhecido pela chave instituição:número de catálogo e contado uma vez. Vale para os registros que informam o número; GBIF e SiBBr passam a trazê-lo a partir da próxima execução semanal.
- Rotina semanal: o speciesLink informa a instituição a partir do prefixo do número de catálogo (VIES, SAMES/CEUNES); o diagnóstico de cada fonte (informados, recebidos, repetidos, únicos) é gravado no status.json; uma falha de fonte abre um alerta (issue) no GitHub e a issue é fechada quando a rotina volta ao normal.
- Taxonomia: auditoria automática (data/auditoria-taxonomia.json) e correções manuais (data/taxonomia-correcoes.json).
- Nova seção “Metodologia” em “O projeto”.
- Testes automáticos da rotina e verificação a cada alteração no GitHub; actions atualizadas para checkout@v5 e setup-node@v5.

## 1.1.6 · 11/12/2026

- speciesLink: a base oscilava (4.292, 2.855 e 3.000 registros) porque a API, ao paginar, repetia registros e deixava outros de fora (4.292 recebidos, 1.292 repetidos, 3.000 únicos), e os que faltavam eram apagados. Agora a coleta pede tudo numa só página (limite de 5.000), repete a coleta juntando o que for novo até estabilizar e, se o resultado cair mais de 10% em relação à base, a fonte é tratada como falha e os registros anteriores são mantidos.

## 1.1.5 · 11/12/2026

- speciesLink: página incompleta da API passa a ser buscada de novo, e a coleta só termina ao alcançar o total informado.

## 1.1.4 · 11/12/2026

- Removida a parte “Herbários capixabas” (gráfico, ajuda e destaque dos códigos VIES, CAP, CEUNES, MBML e CVRD), porque a contagem não era confiável: o speciesLink não informa a instituição, o MBML chega ao GBIF como “INMA” e o VIES aparece no JABOT e no speciesLink ao mesmo tempo. O filtro e o gráfico “Herbários (instituição)” continuam.

## 1.1.3 · 05/12/2026

- Links do speciesLink: cada ponto passa a abrir a página do registro no portal do speciesLink (specieslink.net/search/records/…), e não mais a tela de dados em JSON. Os registros já baixados são corrigidos ao abrir o painel.

## 1.1.2 · 03/12/2026

- speciesLink: registros diferentes que compartilhavam o mesmo identificador deixam de ser descartados (a rotina contava 3.825 de 4.292); o resumo da execução passa a informar quantos registros foram recebidos, repetidos e mantidos.
- SiBBr: quando o servidor nega o acesso à rotina do GitHub (erro 403), o resumo explica o motivo e os registros anteriores são mantidos.
- Rotina semanal: o passo de salvar os dados tenta o envio até 3 vezes e, se falhar, mostra a causa (permissão, tamanho ou conflito).

## 1.1.1 · 02/12/2026

- Links do speciesLink: cada registro passa a abrir a própria página (specieslink.net/guid/<coleção>/<número de catálogo>), em vez da página principal. Os registros já baixados recebem o novo link na próxima execução da rotina semanal.

## 1.1.0 · 29/11/2026

- Nomes científicos: nova opção “Nomes” (sem cultivares, cepas e códigos; ou só espécies válidas). Os códigos UNITE (SH…) e determinações abertas (sp., cf., aff.) deixam de contar como espécies.
- Nova opção “Excluir amostras ambientais (DNA)”, para tratar o grande número de registros de 2018 (amostras de DNA de solo) e um alerta na aba Qualidade dos dados.
- Aba Qualidade dos dados: nova tabela de conferência com a Flora e Funga do Brasil, por fonte.
- Flora e Funga do Brasil: o reino Fungi passa a constar como presente, e níveis intermediários (seção, subgênero, subfamília) não são mais marcados como “não consta”.
- O plural de táxon passou a ser grafado “taxa”, em itálico.
- Numeração de versão e histórico de versões no próprio painel e no arquivo CHANGELOG.md; a partir daqui, cada alteração recebe um novo número.
- Reúne as melhorias feitas desde a 1.0.0: base de dados do repositório com atualização semanal automática; fontes iNaturalist, JABOT, GBIF, SiBBr e speciesLink; Flora e Funga do Brasil (nomes, sinônimos e ocorrência no ES); lista Funga Capixaba (2023); Outline of Fungi (filos e classes) e exclusão de não-Fungi; aba Taxa com seleção e downloads; busca com vários nomes; selecionar/desmarcar tudo nos filtros; caixas “Bases de dados” e “Filtros”; botões “?” com a explicação de cada número; relatório em PDF completo, com bases e referências; selo de copyright.

## 1.0.0 · 2026

- Versão inicial do painel.
